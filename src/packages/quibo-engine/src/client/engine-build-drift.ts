import type { EngineBuild } from '../api/protocol'

/** The app's own build; `packaged` is false for a source install run from a checkout. */
export type AppBuild = { version?: string; commit?: string; commitTime?: string; packaged: boolean }

export type EngineBuildDrift =
  /** The engine sends no build, or the app knows none of its own. */
  | { kind: 'unknown' }
  | { kind: 'current' }
  /** The engine runs code older than this app's: engine fixes since then are missing. */
  | { kind: 'older'; message: string }
  /** A source install whose engine runs another commit than the checkout the app was built from. */
  | { kind: 'differs'; message: string }

const short = (commit: string): string => commit.slice(0, 12)

function versionParts(version: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version)
  return match ? match.slice(1).map(Number) : null
}

/** Negative when a < b; null when either is not a version. */
function compareVersions(a: string, b: string): number | null {
  const left = versionParts(a)
  const right = versionParts(b)
  if (!left || !right) {
    return null
  }
  return left.map((part, index) => part - right[index]).find((diff) => diff !== 0) ?? 0
}

function time(iso: string | undefined): number | null {
  const ms = iso ? Date.parse(iso) : Number.NaN
  return Number.isNaN(ms) ? null : ms
}

function describe(build: EngineBuild): string {
  return [build.version, build.commit && short(build.commit)].filter(Boolean).join(' ')
}

/** Whether the engine runs older code than the installed app, or than a source install's checkout. */
export function compareEngineBuild(
  engine: EngineBuild | null | undefined,
  app: AppBuild
): EngineBuildDrift {
  if (!engine || (!engine.commit && !engine.version)) {
    return { kind: 'unknown' }
  }
  if (engine.commit && app.commit && engine.commit === app.commit) {
    return { kind: 'current' }
  }
  const versions =
    engine.version && app.version ? compareVersions(engine.version, app.version) : null
  const engineTime = time(engine.commitTime)
  const appTime = time(app.commitTime)
  // Releases bump the version; between them, commit time tells source builds apart.
  const older =
    versions !== null && versions !== 0
      ? versions < 0
      : engineTime !== null && appTime !== null && engineTime < appTime
  const running = describe(engine)
  const own = describe(app)
  if (older) {
    return {
      kind: 'older',
      message: `The engine runs older code (${running}) than this Quibo (${own}): update the engine`
    }
  }
  if (!app.packaged && engine.commit && app.commit) {
    return {
      kind: 'differs',
      message: `The engine runs ${short(engine.commit)}, not this checkout's ${short(app.commit)}: rebuild and restart the engine`
    }
  }
  return { kind: 'current' }
}
