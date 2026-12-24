import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../../../../../bots/bot-items-store'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { workerIdentity } from '../../../../../orchestration/workers/identity/worker-identity'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../../core'
import { memoryBotItemsRemote } from '../../messaging/bot-recipient.test-fixture'
import { createWorkerReleaseFixture, isStartReceipt } from '../release/worker-release.test-fixture'
import { ORCHESTRATION_WORKER_START_METHODS } from '../worker-start-method'

vi.mock('../../../bots-items-caller', () => ({
  itemsWriter: (sessionId: string) => ({ bot: { id: sessionId } })
}))

const BOT_SESSION = testOrcaSessionId('3a1b2c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d')
const BOT_ADDRESS = formatOrcaSessionAddress(BOT_SESSION)
const SPEC = 'Reply briefly.\n\nFix search pagination in list view'

function setupItemWorkerStartFixture(options?: { itemTitle?: string; overrideReadTitle?: string }) {
  const release = createWorkerReleaseFixture()
  const items = BotItemsStore.open(':memory:')
  const actor = { kind: 'bot', botId: 'bot-alpha', chatId: 'chat-alpha' } as const
  const { uid } = items.add(
    {
      ownerBotId: 'bot-alpha',
      chatId: 'chat-alpha',
      source: { kind: 'home', title: null },
      title: options?.itemTitle ?? 'Fix search pagination',
      status: 'working',
      links: []
    },
    actor
  )
  const itemNumber = items.get(uid)!.number
  const baseRemote = memoryBotItemsRemote(items)
  const byNumber = vi.fn(async (n: number) => {
    const record = await baseRemote.byNumber(n)
    if (record && options?.overrideReadTitle !== undefined) {
      return { ...record, title: options.overrideReadTitle }
    }
    return record
  })
  const remote = { ...baseRemote, byNumber }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: decideStartMode reads only agentDefaultSurface and nativeChatProviders.
  vi.spyOn(release.runtime, 'requireStore').mockReturnValue({
    getSettings: () => ({ agentDefaultSurface: 'terminal', nativeChatProviders: {} })
  } as never)
  vi.spyOn(release.runtime.bots, 'assertEnabled').mockImplementation(() => {})
  vi.spyOn(release.runtime.bots, 'list').mockReturnValue([])
  vi.spyOn(release.runtime.botItems, 'store').mockReturnValue(remote)
  vi.spyOn(release.runtime.botItems, 'owningChat').mockReturnValue({
    id: 'chat-alpha',
    kind: 'home',
    title: null
  })

  const caller: NonNullable<RpcContext['orchestrationCaller']> = {
    address: BOT_ADDRESS,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: BOT_SESSION,
    sessionId: BOT_SESSION,
    workspaceId: 'repo::worktree'
  }
  const candidate = eraseRpcMethods(ORCHESTRATION_WORKER_START_METHODS).find(
    (entry) => entry.name === 'orchestration.workerStart'
  )
  if (!candidate || isStreamingMethod(candidate)) {
    throw new Error('orchestration.workerStart method not found')
  }
  const startMethod = candidate

  async function callStart(params: Record<string, unknown>) {
    const parsed = startMethod.params ? startMethod.params.parse(params) : undefined
    return startMethod.handler(parsed, { runtime: release.runtime, orchestrationCaller: caller })
  }

  return {
    ...release,
    items,
    itemNumber,
    byNumber,
    callStart,
    dispose() {
      items.dispose()
      release.db.close()
      vi.restoreAllMocks()
    }
  }
}

describe('worker-start default title from linked item', () => {
  const disposers: (() => void)[] = []

  afterEach(() => {
    while (disposers.length > 0) {
      disposers.pop()?.()
    }
  })

  it('uses explicit --task-title over the item title when both are provided', async () => {
    const fixture = setupItemWorkerStartFixture()
    disposers.push(() => fixture.dispose())

    const receipt = await fixture.callStart({
      from: BOT_ADDRESS,
      spec: SPEC,
      taskTitle: 'Explicit worker title',
      origin: `bot-item:${fixture.itemNumber}`,
      agent: 'codex'
    })
    if (!isStartReceipt(receipt)) {
      throw new Error('Expected worker start receipt')
    }

    expect(receipt.state).toBe('ready')
    const dispatch = fixture.db.getDispatchContextById(receipt.dispatchId)
    expect(fixture.db.getTask(dispatch!.task_id)?.task_title).toBe('Explicit worker title')
    expect(workerIdentity(fixture.db, receipt.dispatchId)?.title).toBe('Explicit worker title')
  })

  it('defaults to the item title when --item resolves and --task-title is omitted, reusing the item read', async () => {
    const fixture = setupItemWorkerStartFixture()
    disposers.push(() => fixture.dispose())

    const receipt = await fixture.callStart({
      from: BOT_ADDRESS,
      spec: SPEC,
      origin: `bot-item:${fixture.itemNumber}`,
      agent: 'codex'
    })
    if (!isStartReceipt(receipt)) {
      throw new Error('Expected worker start receipt')
    }

    expect(receipt.state).toBe('ready')
    const dispatch = fixture.db.getDispatchContextById(receipt.dispatchId)
    expect(fixture.db.getTask(dispatch!.task_id)?.task_title).toBe('Fix search pagination')
    expect(workerIdentity(fixture.db, receipt.dispatchId)?.title).toBe('Fix search pagination')
    expect(fixture.db.getRun(dispatch!.run_id)?.objective).toBe('Fix search pagination')
    expect(fixture.byNumber).toHaveBeenCalledTimes(1)
  })

  it('keeps spec first-line title derivation when --item is not passed', async () => {
    const fixture = setupItemWorkerStartFixture()
    disposers.push(() => fixture.dispose())

    const receipt = await fixture.callStart({
      from: BOT_ADDRESS,
      spec: SPEC,
      agent: 'codex'
    })
    if (!isStartReceipt(receipt)) {
      throw new Error('Expected worker start receipt')
    }

    expect(receipt.state).toBe('ready')
    const dispatch = fixture.db.getDispatchContextById(receipt.dispatchId)
    expect(fixture.db.getTask(dispatch!.task_id)?.task_title).toBe('Reply briefly.')
    expect(workerIdentity(fixture.db, receipt.dispatchId)?.title).toBe('Reply briefly.')
    expect(fixture.byNumber).not.toHaveBeenCalled()
  })

  it('falls back silently to the spec first line when the resolved item has a blank title', async () => {
    const fixture = setupItemWorkerStartFixture({ overrideReadTitle: '   ' })
    disposers.push(() => fixture.dispose())

    const receipt = await fixture.callStart({
      from: BOT_ADDRESS,
      spec: SPEC,
      origin: `bot-item:${fixture.itemNumber}`,
      agent: 'codex'
    })
    if (!isStartReceipt(receipt)) {
      throw new Error('Expected worker start receipt')
    }

    expect(receipt.state).toBe('ready')
    const dispatch = fixture.db.getDispatchContextById(receipt.dispatchId)
    expect(fixture.db.getTask(dispatch!.task_id)?.task_title).toBe('Reply briefly.')
    expect(workerIdentity(fixture.db, receipt.dispatchId)?.title).toBe('Reply briefly.')
  })

  it('keeps the existing task title on retries with --task and --retry-of', async () => {
    const fixture = setupItemWorkerStartFixture()
    disposers.push(() => fixture.dispose())

    const first = await fixture.callStart({
      from: BOT_ADDRESS,
      spec: SPEC,
      taskTitle: 'Original task title',
      origin: `bot-item:${fixture.itemNumber}`,
      agent: 'codex'
    })
    if (!isStartReceipt(first)) {
      throw new Error('Expected first worker start receipt')
    }
    const firstDispatch = fixture.db.getDispatchContextById(first.dispatchId)!
    fixture.db.settleWorkerReport({
      taskId: firstDispatch.task_id,
      dispatchId: first.dispatchId,
      outcome: 'failed',
      result: 'first attempt failed'
    })

    const retry = await fixture.callStart({
      from: BOT_ADDRESS,
      task: firstDispatch.task_id,
      retryOf: first.dispatchId,
      origin: `bot-item:${fixture.itemNumber}`,
      agent: 'codex'
    })
    if (!isStartReceipt(retry)) {
      throw new Error('Expected retry worker start receipt')
    }

    expect(retry.state).toBe('ready')
    expect(fixture.db.getTask(firstDispatch.task_id)?.task_title).toBe('Original task title')
    expect(workerIdentity(fixture.db, retry.dispatchId)?.title).toBe('Original task title')
  })

  it('still refuses an unknown --item before creating a task', async () => {
    const fixture = setupItemWorkerStartFixture()
    disposers.push(() => fixture.dispose())

    await expect(
      fixture.callStart({
        from: BOT_ADDRESS,
        spec: SPEC,
        origin: 'bot-item:999',
        agent: 'codex'
      })
    ).rejects.toThrow(/No item 999/)
    expect(fixture.db.listTasks()).toHaveLength(0)
  })
})
