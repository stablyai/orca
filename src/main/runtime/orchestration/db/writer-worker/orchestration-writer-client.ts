import { spawnWorkerThread } from '../../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../../../../worker-threads/worker-thread-request-queue'
import type {
  WorkerRequestTransport,
  WorkerThreadFactory
} from '../../../../worker-threads/worker-thread-transport'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type {
  BotChatWorkspaceLinkRow,
  OrchestrationWriterArgs,
  OrchestrationWriterResults,
  OrchestrationWriterRequest,
  OrchestrationWriterResponse
} from './orchestration-writer-protocol'

const WORKER_ENTRY_FILENAME = 'orchestration-writer-entry.js'
const OPERATION_TIMEOUT_MS = 10_000
const IDLE_TEARDOWN_MS = 60_000

function spawnOrchestrationWriter(): WorkerRequestTransport {
  return spawnWorkerThread(
    resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_ENTRY_FILENAME),
    { name: 'orca-orchestration-db' }
  )
}

export class OrchestrationWriterClient {
  private readonly queue: WorkerThreadRequestQueue<
    OrchestrationWriterRequest,
    OrchestrationWriterResponse
  >

  constructor(
    private readonly path: string | (() => string),
    factory: WorkerThreadFactory = spawnOrchestrationWriter,
    private readonly timeoutMs = OPERATION_TIMEOUT_MS
  ) {
    this.queue = new WorkerThreadRequestQueue({
      name: 'orca-orchestration-db',
      factory,
      idleTeardownMs: IDLE_TEARDOWN_MS,
      maxConsecutiveDeaths: 2,
      queueCap: {
        maxQueuedCalls: 100,
        describeFull: (request) => `too many waiting orchestration calls, ${request.write} refused`
      },
      awaitRetirement: true,
      createUnavailableError: (message) => new Error(`orchestration write failed: ${message}`),
      describeTimeout: (ms) => `the orchestration writer timed out after ${ms}ms`,
      describeExit: (code) => `the orchestration writer exited with code ${code}`,
      describeCrashLoop: (lastError) => `the orchestration writer crashed repeatedly: ${lastError}`,
      onUnavailable: (error) => console.error('[orchestration] writer thread unavailable:', error)
    })
  }

  saveBotChatWorkspaceLink(args: {
    botId: string
    workspaceId: string
    instanceId: string
    chatId: string
  }): Promise<boolean> {
    return this.call('saveBotChatWorkspaceLink', args)
  }

  removeBotChatWorkspaceLink(args: {
    botId: string
    workspaceId: string
    chatId: string
  }): Promise<boolean> {
    return this.call('removeBotChatWorkspaceLink', args)
  }

  readBotChatWorkspaceLinks(botId: string): Promise<BotChatWorkspaceLinkRow[]> {
    return this.call('readBotChatWorkspaceLinks', { botId })
  }

  readLinkedBotIds(): Promise<string[]> {
    return this.call('readLinkedBotIds', undefined)
  }

  hasPairedServerCards(botId: string): Promise<boolean> {
    return this.call('hasPairedServerCards', { botId })
  }

  dispose(): void {
    this.queue.dispose()
  }

  async close(): Promise<void> {
    this.queue.dispose()
    await this.queue.retired()
  }

  private async call<T extends OrchestrationWriterRequest['write']>(
    write: T,
    args: OrchestrationWriterArgs[T]
  ): Promise<OrchestrationWriterResults[T]> {
    const response = await this.queue.dispatch(
      (id) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the generic operation and args are correlated by OrchestrationWriterRequest's discriminated union.
        const request = {
          id,
          path: typeof this.path === 'function' ? this.path() : this.path,
          write,
          args
        } as OrchestrationWriterRequest
        return request
      },
      this.timeoutMs,
      undefined,
      undefined,
      true
    )
    if (!response.ok) {
      throw new Error(errorMessage(response.error))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the worker response value is the result for the discriminated operation sent above.
    return response.value as OrchestrationWriterResults[T]
  }
}
