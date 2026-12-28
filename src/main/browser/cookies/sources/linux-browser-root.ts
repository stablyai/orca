import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveXdgAppConfigDirectory } from '#shared/agent-launch/environment/xdg-app-config-directory'

/** Picks the most recently used Linux Chromium install across native, Flatpak, and Snap roots. */
export async function resolveLinuxBrowserRoot(def: {
  linuxRoot: string
  linuxFlatpakId?: string
  linuxSnapRoots?: readonly string[]
}): Promise<string> {
  const home = process.env.HOME ?? ''
  const nativeRoot = resolveXdgAppConfigDirectory(process.env, home, def.linuxRoot)
  const sandboxedRoots = [
    ...(def.linuxFlatpakId
      ? [join(home, '.var', 'app', def.linuxFlatpakId, 'config', def.linuxRoot)]
      : []),
    ...(def.linuxSnapRoots ?? []).map((root) => join(home, root))
  ]
  // Flatpak and Snap installs keep their profiles inside the sandbox; the most recently used install
  // wins. Callers resolve this once per import and reuse it (DetectedBrowser.rootPath).
  let newest: { root: string; mtimeMs: number } | null = null
  for (const root of [nativeRoot, ...sandboxedRoots]) {
    const mtimeMs = await stat(join(root, 'Local State')).then(
      (info) => (info.isFile() ? info.mtimeMs : null),
      () => null
    )
    if (mtimeMs !== null && (!newest || mtimeMs > newest.mtimeMs)) {
      newest = { root, mtimeMs }
    }
  }
  return newest?.root ?? nativeRoot
}
