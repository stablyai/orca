import {
  DEFAULT_LAYOUT_OWNER,
  LAYOUT_OWNER_BUILD_DISABLED_WARNING,
  LAYOUT_OWNER_BUILD_ENABLED,
  LAYOUT_OWNER_ENV,
  LAYOUT_OWNER_FLAG_FILE_NAME,
  LAYOUT_OWNER_RESOLVED_ENV,
  parseLayoutOwner,
  SERVER_LAYOUT_OWNER_ENV,
  type LayoutOwner
} from '../../shared/workspace-layout/layout-owner-startup'

// orcad imports this before anything else: never import the switch module here, or it evaluates first.

type Env = Record<string, string | undefined>

/** The built Electron main runs the same rules from its banner (config/build-plugins/layout-owner-banner.ts). */
export function resolveHostLayoutOwner(input: {
  server: boolean
  env: Env
  readFlag: () => string | undefined
  /** Tests stand in for a build made with or without ORCA_LAYOUT_OWNER=main. */
  buildEnabled?: boolean
}): { owner: LayoutOwner; warning: string | null } {
  const name = input.server ? SERVER_LAYOUT_OWNER_ENV : LAYOUT_OWNER_ENV
  // An empty value is unset, as a shell's `NAME=` means.
  let raw = input.env[name] || undefined
  let source = name
  if (raw === undefined && !input.server) {
    raw = input.readFlag()
    source = LAYOUT_OWNER_FLAG_FILE_NAME
  }
  const buildEnabled = input.buildEnabled ?? LAYOUT_OWNER_BUILD_ENABLED
  if (raw === undefined) {
    return { owner: buildEnabled ? DEFAULT_LAYOUT_OWNER : 'window', warning: null }
  }
  const owner = parseLayoutOwner(raw)
  if (!owner) {
    const fallback = buildEnabled ? DEFAULT_LAYOUT_OWNER : 'window'
    return {
      owner: fallback,
      warning: `[layout-owner] unknown ${source} value ${JSON.stringify(raw)}; using the ${fallback} path`
    }
  }
  if (owner === 'main' && !buildEnabled) {
    return { owner: 'window', warning: LAYOUT_OWNER_BUILD_DISABLED_WARNING }
  }
  return { owner, warning: null }
}

/** orcad's own value: only the server setting, never one inherited from the desktop that started it. */
export function settleServerLayoutOwnerEnv(
  env: Env = process.env,
  buildEnabled = LAYOUT_OWNER_BUILD_ENABLED
): void {
  if (!buildEnabled) {
    return
  }
  const { owner, warning } = resolveHostLayoutOwner({
    server: true,
    env,
    readFlag: () => undefined,
    buildEnabled
  })
  if (warning) {
    console.warn(warning)
  }
  delete env[LAYOUT_OWNER_ENV]
  env[LAYOUT_OWNER_RESOLVED_ENV] = owner
}
