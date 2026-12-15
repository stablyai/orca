import type { Rollup } from 'vite'
import { describe, expect, it } from 'vitest'
import { assertDeferredPluginAndBackendReadyIsolation } from '../../../build-plugins/main-chunk-isolation-guard'

function chunk(
  name: string,
  fileName: string,
  options: { imports?: string[]; modules?: string[]; isEntry?: boolean } = {}
): Rollup.OutputChunk {
  const modules = Object.fromEntries((options.modules ?? []).map((id) => [id, {}]))
  const stub = {
    type: 'chunk',
    name,
    fileName,
    isEntry: options.isEntry ?? false,
    imports: options.imports ?? [],
    dynamicImports: [],
    modules
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: synthetic Rollup OutputChunk fixture provides every field the isolation guard inspects.
  return stub as unknown as Rollup.OutputChunk
}

describe('main chunk isolation guard', () => {
  it('rejects forbidden deferred plugin modules absorbed into entry or boot chunks', () => {
    const boot = chunk('main-lazy-boot', 'chunks/main-lazy-boot-abc.js', {
      modules: ['/repo/src/main/startup/plugin-startup/main-process-plugins.ts']
    })
    const byFileName = new Map([[boot.fileName, boot]])
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation([boot], byFileName, () => null)
    ).toThrow(/statically contains deferred plugin module/)

    const indexEntry = chunk('index', 'index.js', {
      isEntry: true,
      modules: ['/repo/src/main/plugins/plugin-service.ts']
    })
    const entryMap = new Map([[indexEntry.fileName, indexEntry]])
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation([], entryMap, () => null, [indexEntry])
    ).toThrow(/statically contains deferred plugin module/)
  })

  it('rejects pre-ready leaf chunks statically reaching controller/menu backend-ready chunks', () => {
    const backendReady = chunk('main-lazy-backend-ready', 'chunks/main-lazy-backend-ready-abc.js', {
      modules: ['/repo/src/main/startup/main-window/main-window-controller.ts']
    })
    const preReady = chunk('main-lazy-pre-ready', 'chunks/main-lazy-pre-ready-abc.js', {
      imports: [backendReady.fileName],
      modules: ['/repo/src/main/wsl/host-lifecycle/wsl-host-early-wake.ts']
    })
    const byFileName = new Map([
      [backendReady.fileName, backendReady],
      [preReady.fileName, preReady]
    ])
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation([preReady, backendReady], byFileName, () => null)
    ).toThrow(/Keep pre-ready helpers isolated from controller\/menu chunks/)
  })
})
