// Synthetic RPC transport for the browser creation and client-hosted
// close-intent suites. Fakes only the runtime host boundary; rows live in
// the real app store. No real client, runtime, or host is contacted.
import { beforeEach, vi } from 'vitest'
import { createCompatibleRuntimeStatusResponseIfNeeded } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'

export type RpcParams = { page?: string; [key: string]: unknown }
export type RpcArgs = {
  selector: string
  method: string
  params: RpcParams
  expectedEnvironmentPairingRevision?: number
}

type HarnessState = {
  rpcCalls: RpcArgs[]
  rpcImpl: ((args: RpcArgs) => Promise<unknown>) | undefined
  refreshImpl: ((...args: unknown[]) => void | Promise<void>) | undefined
  settleHook: (() => void | Promise<void>) | undefined
  lastProvisional: string | undefined
}

const H = vi.hoisted((): HarnessState => ({
  rpcCalls: [],
  rpcImpl: undefined,
  refreshImpl: undefined,
  settleHook: undefined,
  lastProvisional: undefined
}))

export { H }

// Toasts schedule on rAF, which the node test environment lacks.
vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback): number => {
  const id = setTimeout(() => callback(Date.now()), 0)
  return Number(id)
})

// The installed transport target; wrapping swaps this holder so the window
// endpoint always delegates to the current implementation.
const transportHolder: { call: ((args: RpcArgs) => Promise<unknown>) | undefined } = {
  call: undefined
}

export function installRpc(
  impl: (args: RpcArgs) => Promise<unknown>,
  placement: 'server' | 'client' = 'server'
): void {
  H.rpcImpl = impl
  transportHolder.call = async (args: RpcArgs) => {
    const status = createCompatibleRuntimeStatusResponseIfNeeded(args)
    if (status) {
      return status
    }
    H.rpcCalls.push(args)
    return H.rpcImpl?.(args)
  }
  Object.assign(globalThis, {
    window: {
      api: {
        runtimeEnvironments: {
          call: (args: RpcArgs) => {
            const call = transportHolder.call
            if (!call) {
              throw new Error('no runtime call transport installed')
            }
            // The pairing pin travels beside params on the wire; forward it
            // untouched like the production bridge does.
            return call(args)
          },
          prepareBrowserClientHostPlacement: async () => {
            if (placement === 'client') {
              return { kind: 'client', browserHostClientId: 'client-1' }
            }
            throw new Error('prepare must be skipped for server placement')
          }
        }
      }
    }
  })
}

/**
 * Route the installed transport through a wrapper (for example to gate a
 * probe RPC) until the returned restore runs.
 */
export function wrapRuntimeEnvironmentCall(
  wrapper: (next: (args: RpcArgs) => Promise<unknown>, args: RpcArgs) => Promise<unknown>
): () => void {
  const previous = transportHolder.call
  if (!previous) {
    throw new Error('no runtime call transport installed')
  }
  transportHolder.call = (args) => wrapper(previous, args)
  return () => {
    transportHolder.call = previous
  }
}

export function tabCloseCalls(): RpcArgs[] {
  return H.rpcCalls.filter((call) => call.method === 'browser.tabClose')
}

export function tabClosePages(): (string | undefined)[] {
  return tabCloseCalls().map((call) => call.params.page)
}

export function captureProvisional(args: RpcArgs): string {
  const provisional = args.params.page
  if (!provisional) {
    throw new Error('browser.tabCreate without a provisional page id')
  }
  H.lastProvisional = provisional
  return provisional
}

export function lastProvisional(): string {
  if (!H.lastProvisional) {
    throw new Error('no provisional page id captured')
  }
  return H.lastProvisional
}

beforeEach(() => {
  transportHolder.call = undefined
  H.rpcCalls.length = 0
  H.rpcImpl = undefined
  H.refreshImpl = undefined
  H.settleHook = undefined
  H.lastProvisional = undefined
})
