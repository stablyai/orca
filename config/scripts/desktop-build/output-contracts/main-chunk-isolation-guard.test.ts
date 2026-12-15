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
  it('rejects deferred plugin runtime and catalog modules absorbed into entry, boot, or plugin-startup', () => {
    const bootWithRuntime = chunk('main-lazy-boot', 'chunks/main-lazy-boot-abc.js', {
      modules: ['/repo/src/main/plugins/runtime/plugin-runtime-binding.ts']
    })
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation(
        [bootWithRuntime],
        new Map([[bootWithRuntime.fileName, bootWithRuntime]]),
        () => null
      )
    ).toThrow(/statically contains deferred plugin module/)

    const bootWithCatalog = chunk('main-lazy-boot', 'chunks/main-lazy-boot-cat.js', {
      modules: ['/repo/src/main/plugins/catalog/plugin-marketplace-service.ts']
    })
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation(
        [bootWithCatalog],
        new Map([[bootWithCatalog.fileName, bootWithCatalog]]),
        () => null
      )
    ).toThrow(/statically contains deferred plugin module/)

    const pluginStartupWithCatalog = chunk(
      'main-lazy-plugin-startup',
      'chunks/main-lazy-plugin-startup-abc.js',
      {
        modules: ['/repo/src/main/plugins/catalog/plugin-marketplace-service.ts']
      }
    )
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation(
        [pluginStartupWithCatalog],
        new Map([[pluginStartupWithCatalog.fileName, pluginStartupWithCatalog]]),
        () => null
      )
    ).toThrow(/statically contains catalog\/management module/)

    const indexEntry = chunk('index', 'index.js', {
      isEntry: true,
      modules: ['/repo/src/main/plugins/plugin-service.ts']
    })
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation(
        [],
        new Map([[indexEntry.fileName, indexEntry]]),
        () => null,
        [indexEntry]
      )
    ).toThrow(/statically contains deferred plugin module/)
  })

  it('rejects pre-ready probes folded with controller/menu modules or placed outside main-lazy-pre-ready', () => {
    const foldedPreReady = chunk('main-lazy-pre-ready', 'chunks/main-lazy-pre-ready-abc.js', {
      modules: [
        '/repo/src/main/startup/diagnostics/event-loop-stall-probe.ts',
        '/repo/src/main/startup/main-window/main-window-controller.ts'
      ]
    })
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation(
        [foldedPreReady],
        new Map([[foldedPreReady.fileName, foldedPreReady]]),
        () => null
      )
    ).toThrow(/statically contains controller\/menu\/boot module/)

    const misplacedProbe = chunk('main-lazy-backend-ready', 'chunks/main-lazy-backend-ready-p.js', {
      modules: ['/repo/src/main/startup/diagnostics/event-loop-stall-probe.ts']
    })
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation(
        [misplacedProbe],
        new Map([[misplacedProbe.fileName, misplacedProbe]]),
        () => null
      )
    ).toThrow(/must live in "main-lazy-pre-ready"/)
  })

  it('rejects desktop-core-composition inside backend-ready closures', () => {
    const backendReady = chunk('main-lazy-backend-ready', 'chunks/main-lazy-backend-ready-abc.js', {
      modules: [
        '/repo/src/main/startup/main-process-ready-backend.ts',
        '/repo/src/main/core-desktop/desktop-core-composition.ts'
      ]
    })
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation(
        [backendReady],
        new Map([[backendReady.fileName, backendReady]]),
        () => null
      )
    ).toThrow(/statically contains desktop-core module/)
  })

  it('rejects controller folded into index startup, backend-ready+plugin in arbitrary chunks, and plugin-startup+catalog in main-lazy-plugins', () => {
    const startup = chunk('main-startup', 'chunks/main-startup-abc.js', {
      modules: ['/repo/src/main/startup/main-window/main-window-controller.ts']
    })
    const indexEntry = chunk('index', 'index.js', {
      isEntry: true,
      imports: [startup.fileName],
      modules: ['/repo/src/main/index.ts']
    })
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation(
        [startup],
        new Map([
          [indexEntry.fileName, indexEntry],
          [startup.fileName, startup]
        ]),
        () => null,
        [indexEntry]
      )
    ).toThrow(/statically contains controller\/menu\/boot module/)

    const browserWithBackendAndPlugin = chunk('main-lazy-browser', 'chunks/main-lazy-browser.js', {
      modules: [
        '/repo/src/main/startup/main-process-ready-backend.ts',
        '/repo/src/main/plugins/plugin-service.ts'
      ]
    })
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation(
        [browserWithBackendAndPlugin],
        new Map([[browserWithBackendAndPlugin.fileName, browserWithBackendAndPlugin]]),
        () => null
      )
    ).toThrow(/statically contains deferred plugin module/)

    const pluginsWithStartupAndCatalog = chunk('main-lazy-plugins', 'chunks/main-lazy-plugins.js', {
      modules: [
        '/repo/src/main/startup/plugin-startup/main-process-plugins.ts',
        '/repo/src/main/plugins/catalog/plugin-marketplace-service.ts'
      ]
    })
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation(
        [pluginsWithStartupAndCatalog],
        new Map([[pluginsWithStartupAndCatalog.fileName, pluginsWithStartupAndCatalog]]),
        () => null
      )
    ).toThrow(/Keep plugin startup isolated|catalog\/management module/)

    const listRpcFoldedInPlugins = chunk(
      'packed-backend-lazy-plugins',
      'chunks/packed-backend-lazy-plugins.js',
      {
        modules: [
          '/repo/src/main/runtime/rpc/methods/plugins/plugin-list-rpc.ts',
          '/repo/src/main/runtime/rpc/methods/plugins/plugins.ts'
        ]
      }
    )
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation(
        [listRpcFoldedInPlugins],
        new Map([[listRpcFoldedInPlugins.fileName, listRpcFoldedInPlugins]]),
        () => null
      )
    ).toThrow(/statically reaches plugin chunk|statically contains deferred plugin module/)

    const readyRuntimeWithPluginService = chunk(
      'main-lazy-browser',
      'chunks/main-lazy-browser.js',
      {
        modules: [
          '/repo/src/main/startup/main-process-ready-runtime.ts',
          '/repo/src/main/plugins/plugin-service.ts'
        ]
      }
    )
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation(
        [readyRuntimeWithPluginService],
        new Map([[readyRuntimeWithPluginService.fileName, readyRuntimeWithPluginService]]),
        () => null
      )
    ).toThrow(/statically contains deferred plugin module/)

    const preReadyWithStore = chunk('main-lazy-pre-ready', 'chunks/main-lazy-pre-ready.js', {
      modules: [
        '/repo/src/main/startup/diagnostics/event-loop-stall-probe.ts',
        '/repo/src/main/runtime/orca-runtime.ts',
        '/repo/src/main/persistence/loading-store/store.ts'
      ]
    })
    expect(() =>
      assertDeferredPluginAndBackendReadyIsolation(
        [preReadyWithStore],
        new Map([[preReadyWithStore.fileName, preReadyWithStore]]),
        () => null
      )
    ).toThrow(/statically contains controller\/menu\/boot module/)
  })
})
