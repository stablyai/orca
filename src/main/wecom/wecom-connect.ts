import { botWeComBots } from '#shared/bot-types'
import {
  BOT_WECOM_BOT_ID_IN_USE,
  BOT_WECOM_CREDENTIALS_REJECTED,
  BOT_WECOM_INSECURE_WS_URL,
  BOT_WECOM_LINK_LIMIT,
  BOT_WECOM_OFF,
  isAllowedWeComWsUrl,
  type ConnectorWeComBotStatus,
  type ConnectorWeComConnectResult
} from '#shared/connector-bot-wecom-contract'
import type {
  WeComBotCredential,
  WeComBotCredentialInput,
  WeComCredentialStore
} from './wecom-credential-store'
import type { WeComHostDeps } from './wecom-host-api'
import type { WeComStateStore } from './wecom-state-store'
import { commitWeComLink, wecomLinkEdit } from './wecom-link-record'
import type { WeComPairingCodes } from './wecom-pairing'

type ConnectOutcome = 'ready' | 'auth_error' | 'timeout'

type ManagedEntry = {
  cred: WeComBotCredential
  connectionState: string
  authError?: string
  transport: { connect(): void; disconnect?(): void }
  onFirstReady?: () => void
}

export type WeComConnectContext = {
  deps: WeComHostDeps
  credentialStore: WeComCredentialStore
  stateStore?: WeComStateStore
  pairing: WeComPairingCodes
  connectTimeoutMs: number
  credentialsCache: Map<string, WeComBotCredential>
  lifecycleGeneration?: number
  ensureStarted(): Promise<void>
  isEnabled(): boolean
  findOrcaBot(botId: string | undefined): ReturnType<WeComHostDeps['getBots']>[number] | undefined
  ensureManaged(cred: WeComBotCredential, connect?: boolean): Promise<ManagedEntry>
  attachBot(cred: WeComBotCredentialInput): Promise<ConnectorWeComBotStatus>
  detachBot(botWid: string): Promise<void>
  botGeneration?(botWid: string): number
  disconnectTransport?(botWid: string): Promise<void>
  getCredential(botWid: string): Promise<WeComBotCredential | null>
  toStatus(botWid: string, credOverride?: WeComBotCredential): ConnectorWeComBotStatus
  pendingReplacements?: Map<string, string>
}

type ConnectInput = {
  botId: string
  botWid: string
  secret: string
  wsUrl?: string
  replaceBotWid?: string
}

// Serialize preflight + link write per botWid so two racers cannot both link one WeCom BotID.
const connectTurns = new Map<string, Promise<unknown>>()

function inBotTurn<T>(botWid: string, run: () => Promise<T>): Promise<T> {
  const turn = (connectTurns.get(botWid) ?? Promise.resolve()).then(run, run)
  connectTurns.set(
    botWid,
    turn.then(
      () => undefined,
      () => undefined
    )
  )
  return turn
}

async function checkConnectPreflight(
  ctx: WeComConnectContext,
  input: ConnectInput,
  botWid: string,
  botId: string,
  existingCred: WeComBotCredential | null
): Promise<{ status: 'auth_error'; error: string } | null> {
  if (!ctx.isEnabled()) {
    return { status: 'auth_error', error: 'wecom_off' }
  }
  if (
    !isAllowedWeComWsUrl(input.wsUrl ?? existingCred?.wsUrl ?? 'wss://openws.work.weixin.qq.com')
  ) {
    return { status: 'auth_error', error: BOT_WECOM_INSECURE_WS_URL }
  }
  if (existingCred && existingCred.botId !== botId) {
    return { status: 'auth_error', error: BOT_WECOM_BOT_ID_IN_USE }
  }
  const usedByOtherLink = ctx.deps
    .getBots()
    .some((b) => b.id !== botId && botWeComBots(b).some((w) => w.wecomBotId === botWid))
  if (usedByOtherLink) {
    return { status: 'auth_error', error: BOT_WECOM_BOT_ID_IN_USE }
  }
  if (input.replaceBotWid && input.replaceBotWid !== botWid) {
    const targetBot = ctx.findOrcaBot(botId)
    if (!targetBot || !botWeComBots(targetBot).some((w) => w.wecomBotId === input.replaceBotWid)) {
      return { status: 'auth_error', error: 'wecom_not_connected' }
    }
  }
  return null
}

async function waitForWeComFirstConnect(
  ctx: WeComConnectContext,
  entry: ManagedEntry
): Promise<ConnectOutcome> {
  const firstOutcome = Promise.withResolvers<ConnectOutcome>()
  let settled = false
  const finishOnce = (outcome: ConnectOutcome) => {
    if (!settled) {
      settled = true
      firstOutcome.resolve(outcome)
    }
  }
  entry.onFirstReady = () => {
    if (entry.connectionState === 'auth_error' || entry.authError !== undefined) {
      finishOnce('auth_error')
    } else {
      finishOnce('ready')
    }
  }
  entry.transport.connect()
  if (entry.connectionState === 'connected' && !entry.authError) {
    finishOnce('ready')
  }
  const timeoutTimer = setTimeout(() => finishOnce('timeout'), ctx.connectTimeoutMs)
  try {
    return await firstOutcome.promise
  } finally {
    clearTimeout(timeoutTimer)
    entry.onFirstReady = undefined
  }
}

function candidateCredential(
  input: ConnectInput,
  existingCred: WeComBotCredential | null,
  botWid: string,
  secret: string,
  replaceBotWid: string | undefined
): WeComBotCredentialInput {
  const wsUrl = input.wsUrl ?? existingCred?.wsUrl
  return {
    botWid,
    botId: input.botId.trim(),
    secret,
    ...(wsUrl ? { wsUrl } : {}),
    ...(existingCred?.ownerUserId ? { ownerUserId: existingCred.ownerUserId } : {}),
    ...(existingCred?.ownerName ? { ownerName: existingCred.ownerName } : {}),
    ...(existingCred?.botName ? { botName: existingCred.botName } : {}),
    ...(existingCred?.installationId ? { installationId: existingCred.installationId } : {}),
    ...(replaceBotWid ? { replaceBotWid } : {})
  }
}

function stillRunning(ctx: WeComConnectContext, generation: number | undefined): boolean {
  return ctx.isEnabled() && (generation === undefined || ctx.lifecycleGeneration === generation)
}

/** Roll back a failed candidate transport without discarding the old account's owed replies or progress. */
type RollbackPlan = {
  botId: string
  botWid: string
  hadLinkBefore: boolean
  previousCred: WeComBotCredentialInput | null
  previousReplaceTarget: string | undefined
  generation: number | undefined
  expectedEpoch?: number
}

/** Restore what this connect displaced without touching a detach/delete that happened meanwhile. */
async function rollbackCandidate(ctx: WeComConnectContext, plan: RollbackPlan): Promise<void> {
  const {
    botId,
    botWid,
    hadLinkBefore,
    previousCred,
    previousReplaceTarget,
    generation,
    expectedEpoch
  } = plan
  if (ctx.botGeneration && ctx.botGeneration(botWid) !== expectedEpoch) {
    return
  }
  if (previousCred && previousReplaceTarget) {
    ctx.pendingReplacements?.set(botWid, previousReplaceTarget)
  } else {
    ctx.pendingReplacements?.delete(botWid)
  }
  await (ctx.disconnectTransport ? ctx.disconnectTransport(botWid) : ctx.detachBot(botWid))
  if (ctx.botGeneration && ctx.botGeneration(botWid) !== expectedEpoch) {
    return
  }
  if (previousCred) {
    const restored = await ctx.credentialStore.saveBot({
      ...previousCred,
      ...(previousCred.installationId ? { installationId: previousCred.installationId } : {})
    })
    ctx.credentialsCache.set(botWid, restored)
    if (stillRunning(ctx, generation)) {
      await ctx.ensureManaged(restored, true)
    }
  } else {
    ctx.credentialsCache.delete(botWid)
    await ctx.credentialStore.deleteBot(botWid).catch(() => false)
    if (ctx.disconnectTransport) {
      await ctx.stateStore?.purgeBot(botWid).catch(() => undefined)
    }
    if (!hadLinkBefore) {
      await ctx.deps
        .updateBot(botId, (b) => {
          const links = botWeComBots(b)
          return links.some((w) => w.wecomBotId === botWid)
            ? { wecomBots: links.filter((w) => w.wecomBotId !== botWid) }
            : {}
        })
        .catch(() => undefined)
    }
  }
}

/** Claim the link under the botWid lock, re-checking cross-bot ownership before writing. */
async function writePendingLink(
  ctx: WeComConnectContext,
  botId: string,
  link: { wecomBotId: string; botName?: string },
  replaceTarget: string | undefined,
  mayWrite: () => boolean = () => true
): Promise<boolean | 'in_use'> {
  if (!mayWrite()) {
    return false
  }
  if (
    ctx.deps
      .getBots()
      .some((b) => b.id !== botId && botWeComBots(b).some((w) => w.wecomBotId === link.wecomBotId))
  ) {
    return 'in_use'
  }
  let savedLink = false
  await ctx.deps.updateBot(botId, (b) => {
    if (
      !mayWrite() ||
      ctx.deps
        .getBots()
        .some(
          (other) =>
            other.id !== botId && botWeComBots(other).some((w) => w.wecomBotId === link.wecomBotId)
        )
    ) {
      return {}
    }
    // Keep the old link during pending_claim; only drop `replaceTarget` at finalization.
    const edit = wecomLinkEdit(b, link, undefined)
    if (edit) {
      savedLink = true
      return edit
    }
    // All slots full: stage the replacement via its persisted credential without a 9th link; the
    // claim-time finalization swaps oldBotWid -> botWid in place and stays within the limit.
    if (replaceTarget && botWeComBots(b).some((w) => w.wecomBotId === replaceTarget)) {
      savedLink = true
    }
    return {}
  })
  return savedLink
}

type ConnectProgress = {
  generation: number | undefined
  epoch: number | undefined
  stillAllowed: () => boolean
  rollback: () => Promise<void>
  runningFailure: () => Promise<ConnectorWeComConnectResult | null>
  checkAccess: () => Promise<ConnectorWeComConnectResult | null>
}

async function commitWeComCandidateLink(
  ctx: WeComConnectContext,
  input: ConnectInput,
  botWid: string,
  saved: WeComBotCredential,
  p: ConnectProgress
): Promise<ConnectorWeComConnectResult> {
  const { checkAccess, rollback } = p
  const botId = input.botId.trim()
  const secret = input.secret.trim()
  const cred = ctx.credentialsCache.get(botWid) ?? saved
  const status = ctx.toStatus(botWid, cred)
  if (
    ctx.deps
      .getBots()
      .some((b) => b.id !== botId && botWeComBots(b).some((w) => w.wecomBotId === botWid))
  ) {
    await rollback()
    return { status: 'auth_error', error: BOT_WECOM_BOT_ID_IN_USE }
  }
  const denied = await checkAccess()
  if (denied) {
    return denied
  }
  if (cred.ownerUserId) {
    const committed = await commitWeComLink(
      ctx,
      async (id, updater) => (p.stillAllowed() ? ctx.deps.updateBot(id, updater) : undefined),
      {
        botWid,
        botId,
        secret,
        ...(saved.wsUrl ? { wsUrl: saved.wsUrl } : {}),
        ownerUserId: cred.ownerUserId,
        ...(cred.ownerName ? { ownerName: cred.ownerName } : {}),
        ...(cred.botName ? { botName: cred.botName } : {})
      },
      input.replaceBotWid
    ).catch(async (error: unknown) => {
      await rollback().catch(() => undefined)
      if (!p.stillAllowed() || (error instanceof Error && error.message === 'wecom_detached')) {
        return null
      }
      throw error
    })
    const afterCommit = await checkAccess()
    if (afterCommit) {
      return afterCommit
    }
    if (!committed) {
      ctx.pendingReplacements?.delete(botWid)
      return { status: 'auth_error', error: BOT_WECOM_LINK_LIMIT }
    }
    ctx.pendingReplacements?.delete(botWid)
    return { status: 'connected', bot: ctx.toStatus(botWid) }
  }

  const link = { wecomBotId: botWid, ...(cred.botName ? { botName: cred.botName } : {}) }
  const replaceTarget =
    input.replaceBotWid && input.replaceBotWid !== botWid ? input.replaceBotWid : undefined
  let savedLink: boolean | 'in_use'
  try {
    savedLink = await writePendingLink(ctx, botId, link, replaceTarget, p.stillAllowed)
  } catch (error) {
    await rollback().catch(() => undefined)
    if (!p.stillAllowed()) {
      return { status: 'auth_error', error: 'denied' }
    }
    throw error
  }
  const afterPendingLink = await checkAccess()
  if (afterPendingLink) {
    return afterPendingLink
  }
  if (savedLink === 'in_use') {
    await rollback()
    return { status: 'auth_error', error: BOT_WECOM_BOT_ID_IN_USE }
  }
  if (!savedLink) {
    await rollback()
    return { status: 'auth_error', error: BOT_WECOM_LINK_LIMIT }
  }
  if (replaceTarget) {
    ctx.pendingReplacements?.set(botWid, replaceTarget)
  } else {
    ctx.pendingReplacements?.delete(botWid)
  }
  const code = ctx.pairing.ensure(botWid)
  return { status: 'pending_claim', bot: { ...status, pairingCode: code }, code }
}

export async function connectWeComCredentials(
  ctx: WeComConnectContext,
  input: ConnectInput,
  opts?: { shouldProceed?: () => boolean }
): Promise<ConnectorWeComConnectResult> {
  await ctx.ensureStarted()
  const botWid = input.botWid?.trim()
  const secret = input.secret?.trim()
  const botId = input.botId?.trim()
  if (!botWid || !secret || !botId) {
    return { status: 'auth_error', error: BOT_WECOM_CREDENTIALS_REJECTED }
  }
  return inBotTurn(botWid, async () => {
    const generation = ctx.lifecycleGeneration
    const epoch = ctx.botGeneration?.(botWid)
    const stillAllowed = (): boolean => opts?.shouldProceed?.() !== false
    const existingCred =
      ctx.credentialsCache.get(botWid) ?? (await ctx.credentialStore.getBot(botWid))
    if (!stillAllowed()) {
      return { status: 'auth_error', error: 'denied' }
    }
    const preflightError = await checkConnectPreflight(ctx, input, botWid, botId, existingCred)
    if (preflightError) {
      return preflightError
    }

    const targetBotBefore = ctx.findOrcaBot(botId)
    const plan: RollbackPlan = {
      botId,
      botWid,
      hadLinkBefore: Boolean(
        targetBotBefore && botWeComBots(targetBotBefore).some((w) => w.wecomBotId === botWid)
      ),
      previousCred: existingCred ? { ...existingCred } : null,
      previousReplaceTarget: ctx.pendingReplacements?.get(botWid),
      generation,
      expectedEpoch: epoch
    }
    const rollback = () => rollbackCandidate(ctx, plan)
    const checkAccess = async (): Promise<ConnectorWeComConnectResult | null> => {
      if (stillAllowed()) {
        return null
      }
      await rollback().catch(() => undefined)
      return { status: 'auth_error', error: 'denied' }
    }
    const runningFailure = async (): Promise<ConnectorWeComConnectResult | null> =>
      (await checkAccess()) ??
      (!stillRunning(ctx, generation)
        ? (await rollback(), { status: 'auth_error' as const, error: BOT_WECOM_OFF })
        : null)
    const p: ConnectProgress = {
      generation,
      epoch,
      stillAllowed,
      rollback,
      runningFailure,
      checkAccess
    }

    if (!stillAllowed()) {
      return { status: 'auth_error', error: 'denied' }
    }
    const saved = await ctx.credentialStore.saveBot(
      candidateCredential(
        input,
        existingCred,
        botWid,
        secret,
        !existingCred?.ownerUserId && input.replaceBotWid !== botWid
          ? input.replaceBotWid
          : undefined
      )
    )
    if (ctx.botGeneration && ctx.botGeneration(botWid) !== epoch) {
      await rollback().catch(() => undefined)
      return { status: 'auth_error', error: 'wecom_detached' }
    }
    const afterSave = await runningFailure()
    if (afterSave) {
      return afterSave
    }
    ctx.credentialsCache.set(botWid, saved)
    if (!existingCred?.ownerUserId && input.replaceBotWid && input.replaceBotWid !== botWid) {
      ctx.pendingReplacements?.set(botWid, input.replaceBotWid)
    }

    let entry: ManagedEntry
    try {
      entry = await ctx.ensureManaged(saved, false)
    } catch (error) {
      await rollback().catch(() => undefined)
      if (!stillAllowed()) {
        return { status: 'auth_error', error: 'denied' }
      }
      throw error
    }
    const afterAttach = await runningFailure()
    if (afterAttach) {
      return afterAttach
    }
    const outcome = await waitForWeComFirstConnect(ctx, entry)
    const afterWait = await runningFailure()
    if (afterWait) {
      return afterWait
    }
    if (outcome !== 'ready') {
      await rollback()
      return { status: 'auth_error', error: BOT_WECOM_CREDENTIALS_REJECTED }
    }
    return commitWeComCandidateLink(ctx, input, botWid, saved, p)
  })
}
