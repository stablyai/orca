import { computerProviderUnavailableMessage } from './computer-provider-unavailable-message'
import { currentComputerProvider, shutdownComputerProviders } from './computer-provider-lifecycle'
import { RuntimeClientError } from './runtime-client-error'
import { ComputerTreeBaselines } from './computer-snapshot-tree-diff'
import { cancelComputerBatch, runComputerBatch } from './batch/computer-batch-executor'
import type { ComputerBatchRun } from '../../shared/computer/computer-batch-types'
import type { ComputerProviderCapabilities } from '../../shared/computer/computer-use-runtime-types'
import { computerTypeTextTargetUnsupportedMessage } from '../../shared/computer/computer-use-type-text-target'
import { errorMessage } from '../../shared/errors/error-message'

type SidecarRequest = {
  id: number
  method: string
  params?: Record<string, unknown>
}

// Handle IPC disconnect too: Windows SIGTERM does not run JavaScript signal handlers.
process.once('disconnect', shutdownProviders)
process.once('SIGTERM', () => {
  shutdownProviders()
  process.exit(0)
})
process.once('SIGINT', () => {
  shutdownProviders()
  process.exit(130)
})
process.once('beforeExit', shutdownProviders)

const treeBaselines = new ComputerTreeBaselines()

process.on('message', (message: unknown) => {
  void handleMessage(message)
})

async function handleMessage(message: unknown): Promise<void> {
  if (!isRequest(message)) {
    return
  }

  try {
    const result = await dispatch(message.method, message.params ?? {})
    process.send?.({ id: message.id, ok: true, result })
  } catch (error) {
    const mapped = errorToResponse(error)
    process.send?.({ id: message.id, ok: false, error: mapped })
  }
}

async function dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
  const provider = currentComputerProvider()
  if (method === 'cancelRun') {
    return await cancelComputerBatch(
      provider,
      typeof params.runId === 'string' ? params.runId : undefined
    )
  }
  if (!provider) {
    throw new RuntimeClientError(
      'unsupported_capability',
      computerProviderUnavailableMessage(process.platform)
    )
  }

  switch (method) {
    case 'capabilities': {
      return withSidecarObservation(await provider.capabilities())
    }
    case 'listApps': {
      return await provider.listApps()
    }
    case 'launchApp': {
      return await provider.launchApp(params)
    }
    case 'listWindows': {
      return await provider.listWindows(params)
    }
    case 'getAppState': {
      return treeBaselines.apply(params, await provider.snapshot(params))
    }
    case 'click': {
      return treeBaselines.apply(params, await provider.action('click', params))
    }
    case 'performSecondaryAction': {
      return treeBaselines.apply(params, await provider.action('performSecondaryAction', params))
    }
    case 'scroll': {
      return treeBaselines.apply(params, await provider.action('scroll', params))
    }
    case 'drag': {
      return treeBaselines.apply(params, await provider.action('drag', params))
    }
    case 'typeText': {
      if (params.elementIndex !== undefined) {
        const unsupported = computerTypeTextTargetUnsupportedMessage(await provider.capabilities())
        if (unsupported) {
          throw new RuntimeClientError('unsupported_capability', unsupported)
        }
      }
      return treeBaselines.apply(params, await provider.action('typeText', params))
    }
    case 'pressKey': {
      return treeBaselines.apply(params, await provider.action('pressKey', params))
    }
    case 'hotkey': {
      return treeBaselines.apply(params, await provider.action('hotkey', params))
    }
    case 'pasteText': {
      return treeBaselines.apply(params, await provider.action('pasteText', params))
    }
    case 'setValue': {
      return treeBaselines.apply(params, await provider.action('setValue', params))
    }
    case 'runSteps': {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the RPC layer validated the batch against ComputerRunStepsParams before sending it here.
      return await runComputerBatch(provider, params as ComputerBatchRun, treeBaselines, (event) =>
        process.send?.({ computerBatchStep: event })
      )
    }
    default:
      throw new RuntimeClientError(
        'invalid_argument',
        `unknown computer sidecar method '${method}'`
      )
  }
}

function withSidecarObservation(
  capabilities: ComputerProviderCapabilities
): ComputerProviderCapabilities {
  const { supports } = capabilities
  return {
    ...capabilities,
    supports: {
      ...supports,
      // Older helpers claim element frames, but no provider returns any.
      observation: { ...supports.observation, elementFrames: false, treeDiff: true }
    }
  }
}

function isRequest(message: unknown): message is SidecarRequest {
  if (!message || typeof message !== 'object') {
    return false
  }
  const record = message as Record<string, unknown>
  return (
    typeof record.id === 'number' &&
    typeof record.method === 'string' &&
    (record.params === undefined || (typeof record.params === 'object' && record.params !== null))
  )
}

function errorToResponse(error: unknown): { code: string; message: string } {
  if (
    error instanceof Error &&
    'code' in error &&
    typeof (error as { code: unknown }).code === 'string'
  ) {
    return { code: (error as { code: string }).code, message: error.message }
  }
  return {
    code: 'accessibility_error',
    message: errorMessage(error)
  }
}

function shutdownProviders(): void {
  shutdownComputerProviders()
}
