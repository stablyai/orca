import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BOT_TOOLS_TOKEN_ENV } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { commitInputDecision } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import {
  ZcodeAppServerRequestError,
  ZcodeAppServerTimeoutError
} from '../app-server/zcode-app-server-errors'
import { asJsonRecord, readNonEmptyString } from '../app-server/zcode-json-record'
import { ZCODE_STRUCTURED_AGENT } from './launch/zcode-structured-agent-definition'
import { zcodeStructuredLaunchPart } from './launch/zcode-structured-launch-resolution'
import { ZcodeCollaborationModes } from './options/zcode-collaboration-modes'
import { ZcodeStructuredOptions } from './options/zcode-structured-options'
import { zcodeInteractionPresentation } from './prompts/zcode-structured-interactions'
import { ZcodeStructuredSession } from './session-lifecycle/zcode-structured-session'
import { openZcodeProviderSession } from './session-lifecycle/zcode-structured-session-commands'
import { createZcodeStructuredLane } from './timeline/zcode-structured-lane'
import { dispatchZcodeTurn } from './turns/zcode-structured-turn-dispatch'
import type {
  ZcodeAppServerConnection,
  ZcodeAppServerHandlers,
  ZcodeAppServerRequestOptions
} from '../app-server/zcode-app-server-connection-types'
import type { ZcodeStructuredResolvedLaunch } from './launch/zcode-structured-launch-resolution'

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
)

const tempDirs: string[] = []
const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

type RpcCall = { method: string; params: unknown }

function fakeConnection(handler: (method: string, params: unknown) => unknown) {
  const calls: RpcCall[] = []
  const connection: ZcodeAppServerConnection = {
    pid: 1234,
    closed: false,
    spawned: Promise.resolve(),
    stderrTail: () => '',
    request: async <T = unknown>(
      method: string,
      params?: unknown,
      options?: ZcodeAppServerRequestOptions
    ) => {
      calls.push({ method, params })
      options?.onWrite?.()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double returns JSON-RPC reply matching each caller's generic T
      return (await handler(method, params)) as T
    },
    notify: () => {},
    respond: () => {},
    respondWithError: () => {},
    pauseReading: () => {},
    resumeReading: () => {},
    close: async () => true,
    forceClose: async () => true
  }
  return { connection, calls }
}

const fakeLaunch = (
  overrides: Partial<ZcodeStructuredResolvedLaunch> = {}
): ZcodeStructuredResolvedLaunch => ({
  command: process.execPath,
  args: ['app-server', '--stdio'],
  runtimeKind: 'standalone-cli',
  cwd: '/tmp/workspace',
  env: {},
  envToDelete: [],
  resumeSessionId: null,
  forkedFromSessionId: null,
  readOnly: null,
  mcpServers: [],
  ...overrides
})

const testLane = (providerSessionId: string) =>
  createZcodeStructuredLane({
    sink: {
      tryAppendTransition: () => ({ accepted: true })
    },
    sessionId: 'orca-sess',
    generation: 'gen-1',
    providerSessionId,
    onChildWorkEvidence: () => {}
  })

const modeSnapshot = (sessionId: string, mode: string) => ({
  session: { sessionId, mode },
  settings: { permission: { mode }, mode: { current: mode } }
})

const readModeParam = (params: unknown): string =>
  readNonEmptyString(asJsonRecord(params)?.mode) ?? ''

const userDispatch = (clientMessageId: string, blocks: AgentJournalMessageItem['blocks']) => ({
  sessionId: 'orca-sess',
  fence: 1,
  clientMessageId,
  body: { kind: 'message' as const, role: 'user' as const, blocks }
})

const testBotRecord = (dir: string): AgentSessionRecord => ({
  schemaVersion: 2,
  sessionId: 'sess-bot',
  provider: 'zcode',
  location: {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'ws-1',
    workspaceKind: 'folder'
  },
  launchDirectory: dir,
  accountHome: agentSessionAccountHome(ZCODE_STRUCTURED_AGENT, dir),
  providerHandleChain: [],
  lease: {
    sessionId: 'sess-bot',
    runtimeKind: 'native',
    runtimeFence: 1,
    handoffStage: null,
    provenHandleLinkId: null,
    ownerProcess: null,
    reservedSpawnToken: null,
    leaseDeadlineAt: 0,
    lastRenewedAt: 0,
    handoffOperationId: null,
    claimKeyId: 'k1',
    claimStatus: 'released',
    unreconciled: false,
    deathEvidence: null
  },
  createdAt: 1,
  updatedAt: 1
})

describe('ZCode structured session follow-ups (STA-37720)', () => {
  it('fails resume when ZCode refuses or ignores the requested permission mode change', async () => {
    const refused = fakeConnection((method) => {
      if (method === 'session/resume') {
        return modeSnapshot('sess_1', 'build')
      }
      throw new Error('Permission mode yolo is disallowed by policy')
    })
    await expect(
      openZcodeProviderSession({
        connection: refused.connection,
        launch: fakeLaunch({ resumeSessionId: 'sess_1', permissionMode: 'full-access' }),
        options: new ZcodeStructuredOptions(),
        fallbackSessionId: 'fallback',
        pickedPermission: 'full-access'
      })
    ).rejects.toThrow(/disallowed by policy/i)

    const ignored = fakeConnection(() => modeSnapshot('sess_1', 'build'))
    const ignoredOpts = new ZcodeStructuredOptions()
    await expect(
      openZcodeProviderSession({
        connection: ignored.connection,
        launch: fakeLaunch({ resumeSessionId: 'sess_1', permissionMode: 'full-access' }),
        options: ignoredOpts,
        fallbackSessionId: 'fallback',
        pickedPermission: 'full-access'
      })
    ).rejects.toThrow(/yolo/i)
    expect(ignoredOpts.modes.permissionMode).toBe('ask')
  })

  it('does not approve a plan when keep-planning feedback is literally "approve"', () => {
    const p = zcodeInteractionPresentation(
      'interaction/requestUserInput',
      {
        requestId: 'req_plan',
        schema: { interaction: 'plan_approval' },
        input: { plan: 'Step 1' }
      },
      'sess_1'
    )!
    expect(p.reply({ kind: 'option', optionId: 'approve' })).toEqual({
      action: 'accept',
      content: { answer_0: 'approve' }
    })

    for (const feedback of ['approve', '  Approve  ']) {
      const ans = asJsonRecord(p.reply({ kind: 'option', optionId: 'reject', feedback }))
      const answer0 = readNonEmptyString(asJsonRecord(ans?.content)?.answer_0)
      expect(ans?.action).toBe('accept')
      expect(answer0?.toLowerCase()).not.toBe('approve')
      expect(answer0?.toLowerCase()).toContain('approve')
    }

    expect(p.reply({ kind: 'option', optionId: 'reject', feedback: 'Add rollback steps' })).toEqual(
      {
        action: 'accept',
        content: { answer_0: 'Add rollback steps' }
      }
    )
  })

  it('passes SessionMcpTools bot identity env and loopback NO_PROXY into ZCode launch env', async () => {
    const dir = makeTempDir('orca-zcode-bot-env-')
    const tools = await SessionMcpTools.for(
      { grant: async () => ({ origin: 'http://127.0.0.1:43210', token: 'bot-secret-token-123' }) },
      { bot: { botId: 'bot-1', folder: dir }, agent: 'zcode' },
      { own: [{ name: 'relay-tool', url: 'https://example.test/mcp', credential: 'cred-1' }] }
    )

    const part = zcodeStructuredLaunchPart()
    const resolved = await part(
      {
        record: testBotRecord(dir),
        permissionMode: 'full-access',
        readOnly: null,
        toolFree: false,
        launchDirectory: async () => dir,
        environment: async () => ({ PATH: '/usr/bin' }),
        commandSettings: () => ({ agentCmdOverrides: { zcode: JSON.stringify(process.execPath) } }),
        instructions: async () => null,
        toolServers: async () => tools
      },
      {}
    )

    expect(resolved.env[BOT_TOOLS_TOKEN_ENV]).toBe('bot-secret-token-123')
    expect(resolved.env.NO_PROXY).toContain('127.0.0.1')
    expect(resolved.env.no_proxy).toContain('127.0.0.1')
  })

  it('preserves chosen Edit or Full access permission when starting in Plan and leaving Plan', async () => {
    const { connection, calls } = fakeConnection((method, params) => {
      if (method === 'session/create') {
        return modeSnapshot('sess_plan', 'build')
      }
      return modeSnapshot('sess_plan', readModeParam(params))
    })
    const options = new ZcodeStructuredOptions()

    await openZcodeProviderSession({
      connection,
      launch: fakeLaunch({ initialInteractionMode: 'plan', permissionMode: 'full-access' }),
      options,
      fallbackSessionId: 'fallback',
      pickedPermission: 'full-access'
    })
    expect(options.modes.isPlan).toBe(true)
    expect(options.reportedOptions()).toMatchObject({
      interactionMode: 'plan',
      permissionMode: 'full-access'
    })

    await options.writeOption(connection, 'sess_plan', 'interactionMode', 'default', 5_000)
    const lastMode = calls
      .filter((c) => c.method === 'session/setMode')
      .map((c) => readModeParam(c.params))
      .at(-1)
    expect(lastMode).toBe('yolo')
    expect(options.reportedOptions()).toMatchObject({
      interactionMode: 'default',
      permissionMode: 'full-access'
    })

    // Legacy ZCode (<4.2): entering Plan via write() must retain legacyPlanMode so changing
    // permission while in Plan does not send session/setMode and exit Plan early.
    const legacy = new ZcodeCollaborationModes()
    const legacyRpc = fakeConnection((_, params) =>
      modeSnapshot('sess_legacy', readModeParam(params))
    )
    legacy.adopt('build')
    await legacy.write(legacyRpc.connection, 'sess_legacy', 'interactionMode', 'plan', 5_000)
    expect(legacy.isLegacyPlan).toBe(true)
    const callsBeforePerm = legacyRpc.calls.length
    await legacy.write(legacyRpc.connection, 'sess_legacy', 'permissionMode', 'accept-edits', 5_000)
    expect(legacyRpc.calls.length).toBe(callsBeforePerm)
    await legacy.write(legacyRpc.connection, 'sess_legacy', 'interactionMode', 'default', 5_000)
    expect(readModeParam(legacyRpc.calls.at(-1)?.params)).toBe('edit')
    expect(legacy.permissionMode).toBe('accept-edits')

    // Refused permissionMode while pinned in Plan must clear the pin and report ZCode's real mode.
    const pinnedRefusal = new ZcodeCollaborationModes()
    pinnedRefusal.adopt('build', true)
    pinnedRefusal.seedPlanPermission('full-access')
    const refusalRpc = fakeConnection(() => ({
      settings: { permission: { mode: 'build', planEnabled: true } }
    }))
    await expect(
      pinnedRefusal.write(
        refusalRpc.connection,
        'sess_refuse',
        'permissionMode',
        'full-access',
        5_000
      )
    ).rejects.toThrow(/yolo/i)
    expect(pinnedRefusal.permissionMode).toBe('ask')
  })

  it('sends instructions once and keeps both IDs when a Plan steer replies first', async () => {
    const prompts: unknown[] = []
    let handlers: ZcodeAppServerHandlers = {}
    const started = Promise.withResolvers<void>()
    const firstReply = Promise.withResolvers<{ accepted: boolean }>()
    const { connection } = fakeConnection((method, params) => {
      if (method === 'session/create') {
        return modeSnapshot('sess_1', 'build')
      }
      if (method === 'session/send' || method === 'v4/command') {
        const first = method === 'session/send'
        const body = asJsonRecord(params)
        const input = first ? body?.content : asJsonRecord(body?.payload)?.text
        prompts.push(input)
        handlers.onNotification?.('session/event', {
          type: first ? 'turn.started' : 'turn.steerDrained',
          payload: { turnId: 't1', input, messageId: first ? 'm1' : 'm2' }
        })
        if (first) {
          started.resolve()
          return firstReply.promise
        }
        return { status: 'accepted' }
      }
      return {}
    })
    const launch = fakeLaunch({ instructions: 'Review rules\n' })
    const session = createTestSession(launch, connection, (h) => {
      handlers = h
    })
    await openTestSession(session, 'ask')
    const first = session.dispatch(userDispatch('c1', [{ type: 'text', text: 'Start' }]))
    await started.promise
    session.options.modes.adopt('build', true)
    const second = await session.dispatch(
      userDispatch('c2', [{ type: 'text', text: 'Plan first' }])
    )
    firstReply.resolve({ accepted: true })

    expect(prompts).toEqual(['Review rules\nStart', 'Plan first'])
    expect(second).toMatchObject({ state: 'accepted', providerIdentity: { uuid: 'm2' } })
    expect(await first).toMatchObject({ state: 'accepted', providerIdentity: { uuid: 'm1' } })
    await session.close()
  })

  it('syncs Plan with local and inline images and only uses legacy Plan when confirmed', async () => {
    const dir = makeTempDir('orca-zcode-img-')
    const webp = Buffer.from('UklGRhwAAABXRUJQVlA4TBAAAAAvAAAAAAdQwChg/wMR0f8A', 'base64')
    const imgPath = join(dir, 'shot')
    writeFileSync(imgPath, webp)

    const file = { type: 'image-ref' as const, alt: 'shot.png', path: imgPath }
    const inline = {
      type: 'image-ref' as const,
      alt: 'inline.png',
      url: `data:image/png;base64,${webp.toString('base64')}`
    }
    const pendingWrites: Promise<void>[] = []
    const sendImage = (
      providerSessionId: string,
      rpc: ReturnType<typeof fakeConnection>,
      options: ZcodeStructuredOptions,
      text: string,
      image: typeof file | typeof inline,
      interactionMode: 'plan' | 'default' = 'plan'
    ) =>
      dispatchZcodeTurn({
        connection: rpc.connection,
        providerSessionId,
        workspacePath: dir,
        options,
        lane: testLane(providerSessionId),
        onModelSwitched: () => {},
        dispatch: {
          ...userDispatch('image', [{ type: 'text', text }, image]),
          executionOptions: { interactionMode },
          admitFreshInput: async (enqueue) => {
            Object.assign(rpc.connection, { pendingWrite: pendingWrites.shift() })
            return commitInputDecision(enqueue('own', false))
          }
        }
      })

    // 1. Local file image + planEnabled: true via v4/command (ZCode 4.2 echoes planEnabled: false on setMode).
    const localRpc = fakeConnection((method) =>
      method === 'session/setMode'
        ? { settings: { permission: { mode: 'yolo', planEnabled: false } } }
        : { status: 'accepted', result: { type: 'inputAccepted', inputId: 'm1' } }
    )
    const opts1 = new ZcodeStructuredOptions()
    opts1.adoptSnapshot({ settings: { permission: { mode: 'yolo', planEnabled: false } } })

    const out1 = await sendImage('sess_img', localRpc, opts1, 'Plan from screenshot', file)
    expect(out1).toEqual({ state: 'admitted' })
    expect(localRpc.calls.some((c) => c.method === 'session/send')).toBe(false)
    expect(localRpc.calls.find((c) => c.method === 'v4/command')?.params).toMatchObject({
      type: 'sendText',
      payload: {
        text: 'Plan from screenshot',
        mode: 'yolo',
        planEnabled: true,
        attachments: [
          { ref: imgPath, fileName: 'shot.png', mime: 'image/webp', bytes: webp.byteLength }
        ]
      }
    })

    // 2. Inline-only data URL image + planEnabled: false via v4/attachment/* + v4/command.
    const uploaded: Buffer[] = []
    const submitted: unknown[] = []
    let onUpload: (() => Promise<unknown>) | undefined
    const inlineRpc = fakeConnection(async (method, params) => {
      if (method === 'session/setMode') {
        return modeSnapshot('sess_in', 'build')
      }
      if (method === 'v4/attachment/chunk') {
        uploaded.push(Buffer.from(readNonEmptyString(asJsonRecord(params)?.dataBase64)!, 'base64'))
      }
      if (method === 'v4/attachment/commit') {
        await onUpload?.()
        return { ref: 'zcode-artifact://sess_in/att-1' }
      }
      if (!method.startsWith('v4/attachment/')) {
        submitted.push(params)
      }
      return { status: 'accepted' }
    })
    const opts2 = new ZcodeStructuredOptions()
    opts2.adoptSnapshot({ settings: { permission: { mode: 'build', planEnabled: true } } })

    // Another frame occupies the writer during admission after the first upload.
    pendingWrites.push(Promise.resolve())
    const out2 = await sendImage('sess_in', inlineRpc, opts2, 'Build this now', inline, 'default')
    expect(out2.state).toBe('admitted')
    expect(inlineRpc.calls.find((c) => c.method === 'v4/attachment/begin')?.params).toMatchObject({
      mime: 'image/webp'
    })
    expect(Buffer.concat(uploaded)).toEqual(webp)
    onUpload = () =>
      opts2.writeOption(inlineRpc.connection, 'sess_in', 'interactionMode', 'default', 5_000)
    const planOnly = sendImage('sess_in', inlineRpc, opts2, 'Plan only', inline)
    await expect(planOnly).rejects.toMatchObject({ outcome: { state: 'rejected' } })
    expect(submitted).toMatchObject([
      {
        type: 'sendText',
        payload: {
          text: 'Build this now',
          mode: 'build',
          planEnabled: false,
          attachments: [
            {
              ref: 'zcode-artifact://sess_in/att-1',
              fileName: 'inline.png',
              mime: 'image/webp',
              bytes: webp.byteLength
            }
          ]
        }
      }
    ])

    // 3. Legacy Plan is confirmed by setMode itself.
    const oldRpc = fakeConnection((method) =>
      method === 'session/setMode'
        ? modeSnapshot('sess_old', 'plan')
        : { messageId: 'msg-fallback' }
    )
    const opts3 = new ZcodeStructuredOptions()
    opts3.adoptSnapshot({ settings: { permission: { mode: 'build', planEnabled: false } } })

    const out3 = await sendImage('sess_old', oldRpc, opts3, 'Plan on older ZCode', file)
    expect(out3).toMatchObject({
      state: 'accepted',
      providerIdentity: { provider: 'zcode', sessionId: 'sess_old', uuid: 'msg-fallback' }
    })
    expect(oldRpc.calls.find((c) => c.method === 'session/send')?.params).toMatchObject({
      sessionId: 'sess_old',
      attachments: [
        { kind: 'image', filename: 'shot.png', mimeType: 'image/webp', localPath: imgPath }
      ]
    })
    expect(opts3.modes.needsPlanSync).toBe(false)

    // 4. A failed v4 command must never replay the image in Build mode.
    const submittedPrompts: unknown[] = []
    const fkRpc = fakeConnection((method, params) => {
      if (method === 'session/setMode') {
        return modeSnapshot('sess_fk', 'build')
      }
      if (method === 'v4/command') {
        submittedPrompts.push(asJsonRecord(params)?.payload)
        return { status: 'failed', message: 'FOREIGN KEY constraint failed' }
      }
      if (method === 'session/send') {
        submittedPrompts.push(params)
        return { messageId: 'msg-fk-fallback' }
      }
      throw new Error(`Unexpected request ${method}`)
    })
    const opts4 = new ZcodeStructuredOptions()
    opts4.adoptSnapshot({ settings: { permission: { mode: 'build', planEnabled: false } } })
    const out4 = await sendImage('sess_fk', fkRpc, opts4, 'First turn image', file)
    expect(out4.state).toBe('rejected')
    expect(opts4.modes.needsPlanSync).toBe(true)
    expect(submittedPrompts).toMatchObject([
      { text: 'First turn image', planEnabled: true, attachments: [{ ref: imgPath }] }
    ])

    // 5. Timeout during attachment staging (before v4/command is sent) rejects instead of 'unknown'.
    const timeoutRpc = fakeConnection((method) => {
      if (method === 'session/setMode') {
        return modeSnapshot('sess_to', 'build')
      }
      throw new ZcodeAppServerTimeoutError(method, 1_000)
    })
    const opts5 = new ZcodeStructuredOptions()
    opts5.adoptSnapshot({ settings: { permission: { mode: 'build', planEnabled: false } } })
    const out5 = await sendImage('sess_to', timeoutRpc, opts5, 'Inline timeout', inline)
    expect(out5.state).toBe('rejected')
  })
})

const createTestSession = (
  launch: ZcodeStructuredResolvedLaunch,
  connection: ZcodeAppServerConnection,
  onHandlers?: (handlers: ZcodeAppServerHandlers) => void
) =>
  new ZcodeStructuredSession('orca-sess', 1, 'gen-1', launch, {
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    eventSink: {
      appendItem: async () => {},
      tryAppendItem: () => ({ accepted: true }),
      written: async () => ({ ok: true })
    },
    onLifecycle: () => {},
    onChildWorkEvidence: () => {},
    onDispatchSettledLate: () => {},
    openConnection: (_launch, handlers = {}) => {
      onHandlers?.(handlers)
      return connection
    }
  })

const openTestSession = (
  session: ZcodeStructuredSession,
  mode: 'ask' | 'accept-edits' | 'full-access'
) =>
  session.open({
    sessionId: 'orca-sess',
    fence: 1,
    acquisitionGeneration: 'gen-1',
    signal: new AbortController().signal,
    permissionMode: () => mode
  })

describe('ZCode startup permission mode reconciliation (STA-37820)', () => {
  it('reports startupPermissionMode on create/resume and holds first-turn dispatch until Ask finishes applying', async () => {
    let serverMode = 'build'
    let modeAtSend: string | null = null
    let releaseSetMode!: () => void
    const setModeStarted = Promise.withResolvers<void>()
    const { connection, calls } = fakeConnection(async (method, params) => {
      if (method === 'session/create') {
        serverMode = readModeParam(params) || 'build'
        return modeSnapshot('sess_new', serverMode)
      }
      if (method === 'session/subscribe') {
        return { ok: true }
      }
      if (method === 'session/setMode') {
        const nextMode = readModeParam(params)
        setModeStarted.resolve()
        await new Promise<void>((resolve) => {
          releaseSetMode = resolve
        })
        serverMode = nextMode
        return modeSnapshot('sess_new', serverMode)
      }
      if (method === 'session/send') {
        modeAtSend = serverMode
        return { messageId: 'msg-1' }
      }
      return {}
    })

    const session = createTestSession(fakeLaunch({ permissionMode: 'ask' }), connection)
    const openResult = await openTestSession(session, 'accept-edits')
    expect(openResult.startupPermissionMode).toBe('accept-edits')

    const applying = session.applyPermissionMode('ask')
    await setModeStarted.promise
    const dispatched = session.dispatch(userDispatch('c1', [{ type: 'text', text: 'First turn' }]))
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(calls.some((c) => c.method === 'session/send')).toBe(false)

    releaseSetMode()
    await applying
    expect(await dispatched).toMatchObject({ state: 'accepted' })
    expect(modeAtSend).toBe('build')
    expect(session.runningPermissionMode).toBe('ask')

    // Resumed session opened with mid-start Accept edits also reports startupPermissionMode: 'accept-edits'.
    const resumedRpc = fakeConnection((method, params) => {
      if (method === 'session/resume') {
        return modeSnapshot('sess_resumed', 'build')
      }
      if (method === 'session/setMode') {
        return modeSnapshot('sess_resumed', readModeParam(params))
      }
      return method === 'session/subagents' ? { subagents: [] } : { ok: true }
    })
    const resumed = createTestSession(
      fakeLaunch({ resumeSessionId: 'sess_resumed', permissionMode: 'ask' }),
      resumedRpc.connection
    )
    const resumedOpen = await openTestSession(resumed, 'accept-edits')
    expect(resumedOpen.startupPermissionMode).toBe('accept-edits')

    // Plan mode v4/command waits for Ask picked during inline image upload so payload.mode is 'build'.
    let releasePlanSetMode!: () => void
    let markPlanSetModeStarted!: () => void
    const planSetModeStarted = new Promise<void>((resolve) => {
      markPlanSetModeStarted = resolve
    })
    let v4SentMode: string | undefined
    let planApplying: Promise<void> | undefined
    const planRpc = fakeConnection(async (method, params) => {
      if (method === 'session/create') {
        return {
          session: { sessionId: 'sess_plan_race' },
          settings: { permission: { mode: 'build', planEnabled: true } }
        }
      }
      if (method === 'v4/attachment/begin') {
        // User switches back to Ask while the inline image is still uploading.
        planApplying = planSession.applyPermissionMode('ask')
        return { uploadId: 'u-plan', state: 'staging', nextChunkIndex: 0 }
      }
      if (method === 'v4/attachment/chunk') {
        return { uploadId: 'u-plan', nextChunkIndex: 1 }
      }
      if (method === 'v4/attachment/commit') {
        return { ref: 'zcode-artifact://sess_plan_race/att-1' }
      }
      if (method === 'session/setMode') {
        const nextMode = readModeParam(params)
        if (nextMode === 'build') {
          markPlanSetModeStarted()
          await new Promise<void>((resolve) => {
            releasePlanSetMode = resolve
          })
        }
        return {
          session: { sessionId: 'sess_plan_race' },
          settings: { permission: { mode: nextMode, planEnabled: true } }
        }
      }
      if (method === 'v4/command') {
        const payload = asJsonRecord(asJsonRecord(params)?.payload)
        v4SentMode = readNonEmptyString(payload?.mode)
        return {
          commandId: 'cmd-plan',
          status: 'accepted',
          result: { type: 'inputAccepted', inputId: 'm-plan' }
        }
      }
      return { ok: true }
    })

    const planSession = createTestSession(
      fakeLaunch({ initialInteractionMode: 'plan', permissionMode: 'ask' }),
      planRpc.connection
    )
    const planOpen = await openTestSession(planSession, 'accept-edits')
    expect(planOpen.startupPermissionMode).toBe('accept-edits')

    const planDispatched = planSession.dispatch(
      userDispatch('c-plan', [
        { type: 'text', text: 'Plan turn' },
        {
          type: 'image-ref',
          alt: 'inline.png',
          url: `data:image/png;base64,${PNG_1X1.toString('base64')}`
        }
      ])
    )
    await planSetModeStarted
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(planRpc.calls.some((c) => c.method === 'v4/command')).toBe(false)

    releasePlanSetMode()
    await planApplying
    expect(await planDispatched).toEqual({ state: 'admitted' })
    expect(v4SentMode).toBe('build')
  })

  it('fails closed on refused Ask downgrade, allows refused upgrades, and rethrows aborted waits', async () => {
    // 1. Failed downgrade (Accept edits -> Ask) rejects dispatch instead of running under Accept edits.
    const downgradeRpc = fakeConnection((method, params) => {
      if (method === 'session/create') {
        return modeSnapshot('sess_fail', readModeParam(params) || 'build')
      }
      if (method === 'session/setMode') {
        throw new ZcodeAppServerRequestError(method, -32000, 'Mode switch rejected')
      }
      return { ok: true }
    })
    const downgrade = createTestSession(
      fakeLaunch({ permissionMode: 'ask' }),
      downgradeRpc.connection
    )
    await openTestSession(downgrade, 'accept-edits')
    const failedDowngrade = downgrade.applyPermissionMode('ask').catch(() => {})
    const blocked = await downgrade.dispatch(
      userDispatch('c1', [{ type: 'text', text: 'Must not run under edit' }])
    )
    await failedDowngrade
    expect(blocked.state).toBe('rejected')
    expect(downgradeRpc.calls.some((c) => c.method === 'session/send')).toBe(false)

    // 2. Failed upgrade (Ask -> Full access) still allows turns to run under the stricter Ask mode.
    const upgradeRpc = fakeConnection((method, params) => {
      if (method === 'session/create') {
        return modeSnapshot('sess_up', readModeParam(params) || 'build')
      }
      if (method === 'session/setMode') {
        throw new ZcodeAppServerRequestError(method, -32000, 'Full access disallowed by policy')
      }
      if (method === 'session/send') {
        return { messageId: 'msg-safe' }
      }
      return { ok: true }
    })
    const upgrade = createTestSession(fakeLaunch({ permissionMode: 'ask' }), upgradeRpc.connection)
    await openTestSession(upgrade, 'ask')
    await expect(upgrade.applyPermissionMode('full-access')).rejects.toThrow(/disallowed/i)
    const allowed = await upgrade.dispatch(
      userDispatch('c2', [{ type: 'text', text: 'Safe under Ask' }])
    )
    expect(allowed).toMatchObject({ state: 'accepted' })

    // 3. Aborting dispatch during a permission wait/retry rethrows (including non-Error reasons)
    //    without cancelling or poisoning the shared session-wide retry for a concurrent turn.
    let setModeAttempt = 0
    let releaseRetrySetMode!: () => void
    let markRetryStarted!: () => void
    const retryStarted = new Promise<void>((resolve) => {
      markRetryStarted = resolve
    })
    const abortRpc = fakeConnection(async (method, params) => {
      if (method === 'session/create') {
        return modeSnapshot('sess_abort', readModeParam(params) || 'build')
      }
      if (method === 'session/setMode') {
        setModeAttempt += 1
        if (setModeAttempt === 1) {
          throw new Error('transient timeout')
        }
        markRetryStarted()
        await new Promise<void>((resolve) => {
          releaseRetrySetMode = resolve
        })
        return modeSnapshot('sess_abort', readModeParam(params))
      }
      if (method === 'session/send') {
        return { messageId: 'msg-after-retry' }
      }
      return { ok: true }
    })
    const abortSession = createTestSession(
      fakeLaunch({ permissionMode: 'ask' }),
      abortRpc.connection
    )
    await openTestSession(abortSession, 'accept-edits')
    await expect(abortSession.applyPermissionMode('ask')).rejects.toThrow(/transient timeout/i)

    const ac = new AbortController()
    const abortedTurn = abortSession.dispatch({
      ...userDispatch('c3', [{ type: 'text', text: 'Aborted retry turn' }]),
      signal: ac.signal
    })
    await retryStarted
    const concurrentTurn = abortSession.dispatch(
      userDispatch('c4', [{ type: 'text', text: 'Concurrent turn' }])
    )
    ac.abort('cancelled')
    await expect(abortedTurn).rejects.toMatchObject({ name: 'AbortError' })

    releaseRetrySetMode()
    expect(await concurrentTurn).toMatchObject({ state: 'accepted' })
    expect(abortSession.runningPermissionMode).toBe('ask')
  })

  it('fails closed after a timed-out upgrade to Full access when switching back to Ask fails (STA-37969)', async () => {
    let failBuild = true
    let handlers: ZcodeAppServerHandlers = {}
    const rpc = fakeConnection((method, params) => {
      if (method === 'session/create') {
        return modeSnapshot('sess_timeout', readModeParam(params) || 'build')
      }
      if (method === 'session/setMode') {
        const mode = readModeParam(params)
        if (mode === 'yolo') {
          throw new ZcodeAppServerTimeoutError(method, 15_000)
        }
        if (mode === 'build' && failBuild) {
          throw new ZcodeAppServerRequestError(method, -32000, 'Temporarily unable to change mode')
        }
        return modeSnapshot('sess_timeout', mode)
      }
      if (method === 'session/send') {
        return { messageId: 'msg-after-timeout' }
      }
      return { ok: true }
    })

    const session = createTestSession(
      fakeLaunch({ permissionMode: 'ask' }),
      rpc.connection,
      (h) => {
        handlers = h
      }
    )
    await openTestSession(session, 'ask')
    expect(session.runningPermissionMode).toBe('ask')

    // 1. Ask -> Full access times out; ZCode may have applied Full access, so mode is now unknown.
    await expect(session.applyPermissionMode('full-access')).rejects.toThrow(/timed out/i)
    expect(session.runningPermissionMode).toBeUndefined()

    // 2. Switching back to Ask fails; pre-send check must retry Ask and fail closed rather than sending.
    await expect(session.applyPermissionMode('ask')).rejects.toThrow(/unable to change mode/i)
    const blocked = await session.dispatch(
      userDispatch('c-blocked', [{ type: 'text', text: 'Must not run under unknown Full access' }])
    )
    expect(blocked.state).toBe('rejected')
    expect(rpc.calls.some((c) => c.method === 'session/send')).toBe(false)

    // 3. A session.updated without a concrete permission mode (planEnabled-only or legacy plan)
    //    must neither fabricate Ask nor let legacy-Plan short-circuit skip setMode(build).
    handlers.onNotification?.('session/event', {
      event: { type: 'session.updated', payload: { planEnabled: true } }
    })
    expect(session.runningPermissionMode).toBeUndefined()
    handlers.onNotification?.('session/event', {
      event: { type: 'session.updated', payload: { mode: 'plan' } }
    })
    await expect(session.applyPermissionMode('ask')).rejects.toThrow(/unable to change mode/i)
    expect(
      (await session.dispatch(userDispatch('c-plan-blocked', [{ type: 'text', text: 'Blocked' }])))
        .state
    ).toBe('rejected')
    expect(rpc.calls.some((c) => c.method === 'session/send')).toBe(false)

    // 4. Once ZCode confirms its real mode via state notification, runningPermissionMode recovers.
    handlers.onNotification?.('session/stateUpdated', {
      snapshot: { settings: { permission: { mode: 'yolo', planEnabled: false } } }
    })
    expect(session.runningPermissionMode).toBe('full-access')

    // 5. Once Ask succeeds on the next dispatch retry, sending resumes safely under Ask.
    failBuild = false
    const allowed = await session.dispatch(
      userDispatch('c-recovered', [{ type: 'text', text: 'Safe once Ask is confirmed' }])
    )
    expect(allowed).toMatchObject({ state: 'accepted' })
    expect(session.runningPermissionMode).toBe('ask')
  })
})
