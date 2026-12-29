import { AsyncLocalStorage } from 'node:async_hooks'

export type WindowWriteAttribution = {
  readonly windowKey: string
  readonly windowKind?: string
  readonly webContentsId?: number
}

const writerScope = new AsyncLocalStorage<WindowWriteAttribution>()

export function runWithWindowWriteAttribution<T>(
  attribution: WindowWriteAttribution | undefined,
  fn: () => T
): T {
  return attribution ? writerScope.run(attribution, fn) : fn()
}

export function currentWindowWriteAttribution(): WindowWriteAttribution | undefined {
  return writerScope.getStore()
}

export function windowWriteTraceAttributes(
  attribution: WindowWriteAttribution | undefined
): Record<string, string | number> {
  if (!attribution) {
    return {}
  }
  return {
    'window.key': attribution.windowKey,
    ...(attribution.windowKind ? { 'window.kind': attribution.windowKind } : {}),
    ...(attribution.webContentsId !== undefined
      ? { 'renderer.webContentsId': attribution.webContentsId }
      : {})
  }
}
