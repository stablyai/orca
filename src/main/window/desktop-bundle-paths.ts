import { join } from 'node:path'
import { resolveMainBundleDir } from '../worker-threads/worker-thread-entry-path'

// This module may land in out/main/chunks; renderer and preload outputs sit beside out/main.
function desktopBundleOutDir(): string {
  return join(resolveMainBundleDir(__dirname), '..')
}

export function desktopRendererHtmlPath(fileName: string): string {
  return join(desktopBundleOutDir(), 'renderer', fileName)
}

export function desktopPreloadPath(): string {
  return join(desktopBundleOutDir(), 'preload', 'index.js')
}
