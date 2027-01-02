import { followAgyHostMove } from './automatic-antigravity-follow'
import {
  agentSessionFailureFact,
  ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { QueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  captureLoginShellEnvironment,
  loginShellEnvironmentRevision
} from '../../shell-environment/login-shell-environment'
import type { AutomaticSwitchStop } from './automatic-switch-adapter'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { antigravityHostAccountHome } from '../../antigravity/acp/antigravity-host-acp'
import { credential } from '../../antigravity/accounts/native-account-test-fixtures'
import { createAntigravityFileCredentialBackend } from '../../antigravity/credentials/native-file-credentials'
import {
  ANTIGRAVITY_CREDENTIAL_CONFLICT,
  markPublishedError
} from '../../antigravity/credentials/native-file-credential-stage'
import { AntigravityKeychainAccessError } from '../../antigravity/credentials/native-macos-credentials'
import { AntigravityAccountService } from '../../antigravity/accounts/native-account-service'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault
} from '../../antigravity/accounts/native-account-store'
import type { projectAntigravityUsageLimits } from '../../rate-limits/providers/antigravity/antigravity-usage-response'
import { createAntigravityAccountUsageRecorderForService } from '../../rate-limits/providers/antigravity/antigravity-account-usage'
import { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { HOST_TEST_NOW as NOW } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  switchAntigravityAfterLimit,
  type HostAutomaticAccountSwitchRequest
} from './automatic-antigravity-account-switch'

export const RESET = NOW + 60_000
const FENCE = 1
export const SOURCE = credential('a', 1)
export const DESTINATION = credential('b', 2)
export const THIRD = credential('c', 3)
export const FOURTH = credential('d', 4)
const TARGET = { runtime: 'host', wslDistro: null } as const

const harnessRateLimits: RateLimitService[] = []

export function stopAgyHarnessRateLimits(): void {
  for (const rl of harnessRateLimits.splice(0)) {
    rl.stop()
  }
}

export function storedAccount(
  id: string,
  credentials: string,
  usage?: ReturnType<typeof projectAntigravityUsageLimits>
) {
  return {
    id,
    email: `${id}@example.invalid`,
    subject: id,
    credentials,
    authMethod: 'consumer',
    createdAt: NOW,
    updatedAt: NOW,
    ...(usage ? { usage: [{ target: TARGET, rateLimits: usage, source: 'active' as const }] } : {})
  }
}

export async function createAgyHarness(
  root: string,
  options: {
    accounts?: ReturnType<typeof storedAccount>[]
    selectedAccountId?: string
    failWrite?: boolean
    conflictAfterBeforeWrite?: boolean
    keychainReadbackTimeout?: boolean
    launchEnvironment?: () => Promise<Record<string, string>>
    onVaultRead?: () => void | Promise<void>
    onSaveState?: () => void
    readError?: () => Error | undefined
    automaticSelection?: () => Promise<boolean | 'timeout'>
    onSwitched?: () => void
    onFlushState?: () => void
    now?: () => number
    withRateLimits?: boolean
  } = {}
) {
  const home = antigravityHostAccountHome(root)
  const directory = join(root, '.gemini', 'antigravity-cli')
  const path = join(directory, 'antigravity-oauth-token')
  await mkdir(directory, { recursive: true })
  let vault: AntigravityAccountVault = {
    selectedAccountId: options.selectedAccountId ?? 'a',
    accounts: options.accounts ?? [
      storedAccount('a', SOURCE),
      storedAccount('b', DESTINATION),
      storedAccount('c', THIRD)
    ]
  }
  const activeCred =
    vault.accounts.find((a) => a.id === vault.selectedAccountId)?.credentials ?? SOURCE
  await writeFile(path, activeCred, { mode: 0o600 })
  let settings = getDefaultSettings(root)
  settings.automaticAccountSwitching = true
  const store: AntigravityAccountStore = {
    read: async () => {
      await options.onVaultRead?.()
      return structuredClone(vault)
    },
    write: async (next) => {
      vault = structuredClone(next)
    }
  }
  const backend = createAntigravityFileCredentialBackend(path)
  const service = new AntigravityAccountService(
    store,
    {
      ...backend,
      read: async () => {
        const error = options.readError?.()
        if (error) {
          throw error
        }
        return backend.read()
      },
      ...(options.automaticSelection ? { automaticSelection: options.automaticSelection } : {}),
      write: async (contents, expected, beforeWrite) => {
        if (options.failWrite) {
          throw new Error('credential write failed')
        }
        if (options.conflictAfterBeforeWrite) {
          beforeWrite?.()
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
        if (options.keychainReadbackTimeout) {
          await backend.write(contents, expected, beforeWrite)
          throw markPublishedError(
            new AntigravityKeychainAccessError('antigravityKeychainUnanswered')
          )
        }
        await backend.write(contents, expected, beforeWrite)
      }
    },
    options.now ?? (() => NOW),
    undefined,
    () => true
  )
  const rateLimits = options.withRateLimits ? new RateLimitService() : null
  if (rateLimits) {
    harnessRateLimits.push(rateLimits)
    rateLimits.setAntigravityAccountUsageRecorder(
      createAntigravityAccountUsageRecorderForService(service)
    )
    await rateLimits.syncAntigravityAccountsSnapshot()
  }
  const makeCut = async (
    id: string,
    accountId: string,
    model: string | undefined,
    resetsAt: number | null = RESET
  ) => {
    const transcriptDir = join(directory, 'brain', id, '.system_generated', 'logs')
    await mkdir(transcriptDir, { recursive: true })
    await writeFile(join(transcriptDir, 'transcript.jsonl'), '{}\n')
    const record = agentSessionRecordFixture({
      sessionId: id,
      provider: 'antigravity',
      accountHome: home,
      launchedAccount: { accountHome: home, accountId, fence: FENCE },
      providerHandleChain: [
        {
          linkId: id,
          origin: 'created',
          mintedAtFence: FENCE,
          observedAt: NOW,
          handle: {
            agent: 'antigravity',
            transport: 'acp',
            nativeId: id,
            resumeCursor: JSON.stringify({
              v: 1,
              auth: 'agy-login',
              ...(model ? { model } : {})
            })
          }
        }
      ]
    })
    return {
      id,
      record,
      home,
      cut: {
        chain: 0,
        turnItemId: id,
        fence: FENCE,
        turnEndedAt: NOW - 1,
        ...(resetsAt !== null ? { resetsAt } : {})
      }
    }
  }
  const stops: AutomaticSwitchStop[] = []
  const switchRequest = (request: HostAutomaticAccountSwitchRequest, now = NOW) =>
    switchAntigravityAfterLimit(request, {
      runtime: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime only reads getSettings.
        requireStore: () => ({ getSettings: () => settings }) as never,
        getUsageRateLimits: () => rateLimits,
        onAntigravityAccountSwitched: async () => {
          options.onSwitched?.()
          return {}
        }
      },
      settings: () => settings,
      saveState: (patch) => {
        options.onSaveState?.()
        settings = { ...settings, ...patch }
      },
      flushState: async () => options.onFlushState?.(),
      launchEnvironment: options.launchEnvironment ?? (async () => ({ HOME: root })),
      now: options.now ?? (() => now),
      service
    })
  const runSwitch = async (cuts: HostAutomaticAccountSwitchRequest['cuts'], now = NOW) =>
    switchRequest(
      {
        provider: 'antigravity',
        stop: (reason) => {
          stops.push(reason)
        },
        hostId: cuts[0].record?.location.executionHostId ?? 'local',
        cuts,
        isCurrent: () => true,
        commitAtCut: async (_, run) => run()
      },
      now
    )

  return {
    service,
    followHostMove: followAgyHostMove(
      {
        settings: () => settings,
        isAgyHost: () => true,
        requireStore: () => ({
          getSettings: () => settings,
          updateSettings: (p) => Object.assign(settings, p),
          flushPendingOrThrowAsync: async () => {}
        })
      },
      () => vault.selectedAccountId
    ),
    rateLimits,
    makeCut,
    runSwitch,
    switchRequest,
    stops,
    settleRateLimits: async () => {
      // Drain the post-switch active fetch so its late finish() op cannot race the next switch.
      await rateLimits?.refreshForAntigravityAccountChange(undefined, { awaitFetch: true })
      await service.settled()
      expect(await service.automaticSelectionBlock()).toBeNull()
    },
    settings: () => settings,
    setAutomaticSwitching: (enabled: boolean) => {
      settings = { ...settings, automaticAccountSwitching: enabled }
    },
    setPaused: (ids: string[]) => {
      settings = { ...settings, pausedAccounts: { antigravity: ids } }
    },
    vault: () => vault,
    tokenContents: () => readFile(path, 'utf8')
  }
}

export async function switchDuringShellRefresh(root: string, path: string) {
  const capture = (env: Record<string, string>) =>
    captureLoginShellEnvironment({
      shellOverride: root,
      env: {},
      startedAfter: Infinity,
      spawner: async () => env
    })
  await capture({ HOME: root, PATH: '/bin' })
  const revision = loginShellEnvironmentRevision()
  const h = await createAgyHarness(root, {
    launchEnvironment: async () => {
      const env = { PATH: path, HOME: root }
      await capture(env)
      return env
    }
  })
  await h.runSwitch([await h.makeCut('shell-refresh', 'a', 'gemini-4-neon-high')])
  return {
    selected: h.vault().selectedAccountId,
    stops: h.stops,
    delta: loginShellEnvironmentRevision() - revision
  }
}

export async function appendRefusalTurn(
  rig: QueuedMessageTestRig,
  sessionId: string,
  at: number,
  resetsAt: number,
  denied: boolean,
  id?: string
) {
  const { journal } = await rig.host.conversation(sessionId)
  const fence = rig.store.getRecord(sessionId)!.lease.runtimeFence
  const turnId = id ?? 'turn-1'
  const turn = { provider: 'legacy' as const, agent: 'antigravity', sessionId, recordId: turnId }
  await journal.appendItem(
    turn,
    {
      kind: 'turn',
      turnId,
      providerTurnId: turnId,
      ...(id && { userItemId: agentJournalSubmissionKey(id) }),
      state: 'completed',
      outcome: 'failure',
      startedAt: at,
      completedAt: at + 1
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const fact = denied
    ? agentSessionFailureFact('providerRejected', { predictionPermissionDenied: true })
    : agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } })
  await journal.appendItem(
    { provider: 'orca', clientMessageId: `${turnId}-limit` },
    {
      kind: 'status',
      ...agentSessionFailureWords(fact, { surface: 'row' }),
      ...(denied && {
        providerFrame: {
          provider: 'antigravity',
          kind: ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND,
          payload: boundPayload('denied', PROVIDER_FRAME_PAYLOAD_LIMITS)
        }
      })
    },
    { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
  )
}
