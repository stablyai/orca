// Windows drive mounts from /proc/self/mountinfo, which (unlike /proc/mounts) says which subfolder a bind mount shows.

export type WindowsDriveMount = {
  mountPoint: string
  /** The drive root as this computer spells it (`C:\`), or null when the mount is not a whole lettered drive. */
  windowsRoot: string | null
}

/** Decode mountinfo octal escapes, including whitespace and backslashes. */
function decodeField(field: string): string {
  return field.replace(/\\([0-7]{3})/g, (_match, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8))
  )
}

function isWindowsDriveMount(type: string, superOptions: string): boolean {
  if (type === 'drvfs' || type === 'virtiofs') {
    return true
  }
  // /usr/lib/wsl/drivers and other WSL shares are 9p too; only aname=drvfs is a Windows drive.
  return type === '9p' && /(?:^|[,;])aname=drvfs(?:[,;]|$)/.test(superOptions)
}

type MountEntry = WindowsDriveMount & { id: string; parentId: string; windowsDrive: boolean }

function parseMountInfo(mountInfo: string): MountEntry[] {
  const mounts: MountEntry[] = []
  for (const line of mountInfo.split('\n')) {
    const fields = line.trim().split(/\s+/)
    const separator = fields.indexOf('-')
    if (separator < 5 || fields.length < separator + 3) {
      continue
    }
    const root = decodeField(fields[3])
    const mountPoint = decodeField(fields[4]).replace(/\/+$/, '')
    const [type, source, superOptions = ''] = fields.slice(separator + 1).map(decodeField)
    if (!mountPoint) {
      continue
    }
    const windowsDrive = isWindowsDriveMount(type, superOptions)
    // A wrong prefill is worse than none: only a whole drive named by letter maps to `X:\`.
    const letter = windowsDrive && root === '/' ? /^([A-Za-z]):\\?$/.exec(source)?.[1] : undefined
    mounts.push({
      id: fields[0],
      parentId: fields[1],
      mountPoint,
      windowsRoot: letter ? `${letter.toUpperCase()}:\\` : null,
      windowsDrive
    })
  }
  return mounts
}

const toDriveMount = ({ mountPoint, windowsRoot }: MountEntry): WindowsDriveMount => ({
  mountPoint,
  windowsRoot
})

export function parseWindowsDriveMountInfo(mountInfo: string): WindowsDriveMount[] {
  return parseMountInfo(mountInfo)
    .filter((mount) => mount.windowsDrive)
    .map(toDriveMount)
}

/** The mounts a path can still reach: mountinfo also lists ones a later mount covers. */
function visibleMounts(mounts: readonly MountEntry[]): MountEntry[] {
  const byId = new Map(mounts.map((mount) => [mount.id, mount]))
  // A mount made inside another is its child, so a sibling inside one was there first and is hidden.
  const buried = (mount: MountEntry, seen: ReadonlySet<string> = new Set()): boolean => {
    if (
      mounts.some(
        (other) =>
          other.parentId === mount.parentId && mount.mountPoint.startsWith(`${other.mountPoint}/`)
      )
    ) {
      return true
    }
    const parent = byId.get(mount.parentId)
    return !!parent && !seen.has(parent.id) && buried(parent, new Set([...seen, mount.id]))
  }
  return mounts.filter(
    (mount) =>
      !buried(mount) &&
      !mounts.some(
        (other) =>
          other !== mount && other.parentId === mount.id && other.mountPoint === mount.mountPoint
      )
  )
}

/**
 * The visible drive mounts, plus the visible Linux mounts at or inside one (`windowsRoot: null`),
 * whose files aren't on the drive.
 */
export function parseWindowsDriveMountInfoWithNested(mountInfo: string): WindowsDriveMount[] {
  const mounts = parseMountInfo(mountInfo)
  const drives = mounts.filter((mount) => mount.windowsDrive)
  return visibleMounts(mounts)
    .filter(
      (mount) =>
        mount.windowsDrive ||
        drives.some(({ mountPoint }) => `${mount.mountPoint}/`.startsWith(`${mountPoint}/`))
    )
    .map(toDriveMount)
}
