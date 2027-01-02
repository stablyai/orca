// Windows drive mounts from /proc/self/mountinfo, which (unlike /proc/mounts) says which subfolder a bind mount shows.

export type WindowsDriveMount = {
  mountPoint: string
  /** The drive root as this computer spells it (`C:\`), or null when the mount is not a whole lettered drive. */
  windowsRoot: string | null
}

/** Decode mountinfo octal escapes, including whitespace and backslashes. */
export function decodeMountInfoField(field: string): string {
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
    // Only ASCII spaces delimit fields. A nonbreaking space can belong to a Linux mount name.
    const fields = line.trim().split(/ +/)
    const separator = fields.indexOf('-')
    if (separator < 5 || fields.length < separator + 3) {
      continue
    }
    const root = decodeMountInfoField(fields[3])
    const mountPoint = decodeMountInfoField(fields[4]).replace(/\/+$/, '')
    const [type, source, superOptions = ''] = fields.slice(separator + 1).map(decodeMountInfoField)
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

function isInside(mountPoint: string, folders: ReadonlySet<string>): boolean {
  for (let end = mountPoint.indexOf('/', 1); end !== -1; end = mountPoint.indexOf('/', end + 1)) {
    if (folders.has(mountPoint.slice(0, end))) {
      return true
    }
  }
  return false
}

/** The mounts a path can still reach: mountinfo also lists ones a later mount covers. */
function visibleMounts(mounts: readonly MountEntry[]): MountEntry[] {
  const byId = new Map(mounts.map((mount) => [mount.id, mount]))
  const childMountPoints = new Map<string, Set<string>>()
  for (const { parentId, mountPoint } of mounts) {
    const siblings = childMountPoints.get(parentId)
    if (siblings) {
      siblings.add(mountPoint)
    } else {
      childMountPoints.set(parentId, new Set([mountPoint]))
    }
  }
  const buriedById = new Map<string, boolean>()
  const isBuried = (mount: MountEntry): boolean => {
    const chain: string[] = []
    let buried = false
    for (let next: MountEntry | undefined = mount; next; next = byId.get(next.parentId)) {
      const known = buriedById.get(next.id)
      if (known !== undefined) {
        buried = known
        break
      }
      chain.push(next.id)
      // A mount made inside another is its child, so a sibling inside one was there first and is hidden.
      buried = isInside(next.mountPoint, childMountPoints.get(next.parentId)!)
      // Until the walk ends this also stops a malformed parent cycle.
      buriedById.set(next.id, buried)
      if (buried) {
        break
      }
    }
    for (const id of chain) {
      buriedById.set(id, buried)
    }
    return buried
  }
  return mounts.filter(
    (mount) => !childMountPoints.get(mount.id)?.has(mount.mountPoint) && !isBuried(mount)
  )
}

export function visibleMountPoints(mountInfo: string): string[] {
  return visibleMounts(parseMountInfo(mountInfo)).map((mount) => mount.mountPoint)
}

/**
 * The visible drive mounts, plus the visible Linux mounts at or inside one (`windowsRoot: null`),
 * whose files aren't on the drive.
 */
export function parseWindowsDriveMountInfoWithNested(mountInfo: string): WindowsDriveMount[] {
  const mounts = parseMountInfo(mountInfo)
  const driveMountPoints = new Set(
    mounts.filter((mount) => mount.windowsDrive).map((mount) => mount.mountPoint)
  )
  return visibleMounts(mounts)
    .filter(
      ({ mountPoint }) => driveMountPoints.has(mountPoint) || isInside(mountPoint, driveMountPoints)
    )
    .map(toDriveMount)
}
