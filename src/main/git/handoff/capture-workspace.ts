import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import {
  indexRecords,
  readWorkspaceInventory,
  type TreeEntry,
  type WorkspaceInventory
} from './workspace-inventory'
import {
  directoryStamp,
  lstatIfPresent,
  MAX_GIT_OUTPUT,
  refuse,
  WorkspaceCaptureError
} from './workspace-path-policy'
import {
  captureEnv,
  gitConfig,
  gitLine,
  gitTimeout,
  inspectSource,
  isPathInside,
  oidLine
} from './capture-source'

export type CapturedWorkspace = {
  headOid: string
  originalRef: string
  indexTree: string
  workTree: string
  inventory: WorkspaceInventory
  sourceRoot: string
  sourceState: string
  sourceDigest: string
  privateGitDir: string
  privateStamp: string
  objectReadEnv: Readonly<NodeJS.ProcessEnv>
}

type CaptureOptions = { root: string; scratchRoot: string; signal?: AbortSignal }
const activeRoots = new Set<string>()
function privateWriter(cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  return async (args: string[], overrides: NodeJS.ProcessEnv = {}, stdin?: string) => {
    signal?.throwIfAborted()
    const { stdout, stderr } = await gitExecFileAsync([...gitConfig, ...args], {
      cwd,
      env: { ...env, ...overrides },
      stdin,
      signal,
      maxBuffer: MAX_GIT_OUTPUT,
      timeout: gitTimeout,
      privateIndexOnly: true,
      terminationBarrier: 'wait-for-posix-group'
    })
    if (stderr) {
      refuse('CAPTURE_FAILED')
    }
    signal?.throwIfAborted()
    return stdout
  }
}

async function ownerOnly(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await chmod(file, 0o700)
      await ownerOnly(file)
    } else if (entry.isFile() && (await lstat(file)).nlink === 1) {
      await chmod(file, 0o600)
    } else {
      refuse('CAPTURE_FAILED')
    }
  }
}

async function buildCapture(
  root: string,
  scratch: string,
  scratchStamp: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal
) {
  const before = await inspectSource(root, env, signal)
  if (
    [root, before.gitDir, before.commonDir].some(
      (dir) => isPathInside(dir, scratch) || isPathInside(scratch, dir)
    )
  ) {
    refuse('UNSUPPORTED_PATH')
  }
  if ((await directoryStamp(scratch)) !== scratchStamp) {
    refuse('CAPTURE_FAILED')
  }
  const privateGitDir = await mkdtemp(path.join(scratch, 'workspace-'))
  const privateStamp = await directoryStamp(privateGitDir)
  const clean = async () => {
    if (
      (await directoryStamp(scratch)) !== scratchStamp ||
      (await directoryStamp(privateGitDir)) !== privateStamp
    ) {
      refuse('CAPTURE_FAILED')
    }
    await rm(privateGitDir, { recursive: true })
  }
  try {
    const isolatedEnv = {
      ...env,
      HOME: privateGitDir,
      XDG_CONFIG_HOME: privateGitDir,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_DIR: privateGitDir
    }
    const init = privateWriter(privateGitDir, isolatedEnv, signal)
    await init(['-c', 'init.defaultBranch=handoff', 'init', '--bare', '--template='])
    const objects = path.join(privateGitDir, 'objects')
    if (
      gitLine(await init(['rev-parse', '--absolute-git-dir'])) !== privateGitDir ||
      gitLine(await init(['rev-parse', '--is-bare-repository'])) !== 'true' ||
      path.resolve(privateGitDir, gitLine(await init(['rev-parse', '--git-path', 'objects']))) !==
        objects
    ) {
      refuse('CAPTURE_FAILED')
    }
    await directoryStamp(objects)
    const alternate = `"${before.objectPath.replace(/[\\"]/g, '\\$&')}"`
    const objectReadEnv = Object.freeze({
      GIT_DIR: privateGitDir,
      GIT_OBJECT_DIRECTORY: objects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: alternate,
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_NO_LAZY_FETCH: '1',
      GIT_ALLOW_PROTOCOL: '',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null'
    })
    const write = privateWriter(privateGitDir, { ...isolatedEnv, ...objectReadEnv }, signal)
    const rawDir = path.join(privateGitDir, 'raw')
    await mkdir(rawDir, { mode: 0o700 })
    const staged: string[] = []
    const readInventory = (source: typeof before, stage: boolean) =>
      readInventoryForSource(
        root,
        source,
        signal,
        stage
          ? async (oid, bytes) => {
              await writeFile(path.join(rawDir, String(staged.length)), bytes, {
                mode: 0o600,
                flag: 'wx'
              })
              staged.push(oid)
            }
          : undefined
      )
    const { inventory, digest } = await readInventory(before, true)
    const writeTree = async (
      name: 'staged-index' | 'work-index',
      entries: readonly TreeEntry[]
    ) => {
      const index = path.join(privateGitDir, name)
      const overrides = { GIT_INDEX_FILE: index }
      if (
        path.resolve(
          privateGitDir,
          gitLine(await write(['rev-parse', '--git-path', 'index'], overrides))
        ) !== index ||
        (await lstatIfPresent(index))
      ) {
        refuse('CAPTURE_FAILED')
      }
      await write(['read-tree', '--empty'], overrides)
      if (entries.length) {
        await write(['update-index', '-z', '--index-info'], overrides, indexRecords(entries))
      }
      if (name === 'staged-index') {
        return oidLine(
          await write(['write-tree', '--missing-ok'], {
            ...overrides,
            GIT_ALTERNATE_OBJECT_DIRECTORIES: ''
          })
        )
      }
      return oidLine(await write(['write-tree'], overrides))
    }
    const hashes = staged.length
      ? (
          await write(
            ['hash-object', '-w', '--no-filters', '--stdin-paths'],
            { GIT_ALTERNATE_OBJECT_DIRECTORIES: '' },
            staged.map((_, index) => `raw/${index}\n`).join('')
          )
        ).split('\n')
      : ['']
    if (
      hashes.pop() !== '' ||
      hashes.length !== staged.length ||
      hashes.some((hash, index) => hash !== staged[index])
    ) {
      refuse('CAPTURE_FAILED')
    }
    const indexTree = await writeTree('staged-index', inventory.index)
    const workTree = await writeTree('work-index', inventory.work)
    await rm(rawDir, { recursive: true })
    await ownerOnly(privateGitDir)

    const after = await inspectSource(root, env, signal)
    if (after.state !== before.state || (await readInventory(after, false)).digest !== digest) {
      refuse('SOURCE_CHANGED')
    }
    if ((await inspectSource(root, env, signal)).state !== before.state) {
      refuse('SOURCE_CHANGED')
    }
    return {
      capture: {
        headOid: before.headOid,
        originalRef: before.originalRef,
        indexTree,
        workTree,
        inventory,
        sourceRoot: root,
        sourceState: before.state,
        sourceDigest: digest,
        privateGitDir,
        privateStamp,
        objectReadEnv
      },
      clean
    }
  } catch (error) {
    await clean()
    throw error
  }
}

export async function withCapturedWorkspace<T>(
  { root, scratchRoot, signal }: CaptureOptions,
  consume: (capture: CapturedWorkspace) => Promise<T> | T
): Promise<T> {
  let heldRoot: string | undefined
  let result: Awaited<ReturnType<typeof buildCapture>> | undefined
  try {
    try {
      signal?.throwIfAborted()
      if (
        process.platform !== 'darwin' ||
        !path.isAbsolute(root) ||
        !path.isAbsolute(scratchRoot)
      ) {
        refuse('UNSUPPORTED_REPOSITORY')
      }
      const canonicalRoot = await realpath(root)
      const scratch = await realpath(scratchRoot)
      const scratchInfo = await lstat(scratchRoot, { bigint: true })
      if (
        !scratchInfo.isDirectory() ||
        scratchInfo.uid !== BigInt(process.getuid!()) ||
        (scratchInfo.mode & 0o777n) !== 0o700n
      ) {
        refuse('UNSUPPORTED_PATH')
      }
      if (activeRoots.has(canonicalRoot)) {
        refuse('SOURCE_BUSY_OR_UNKNOWN')
      }
      activeRoots.add(canonicalRoot)
      heldRoot = canonicalRoot
      result = await buildCapture(
        canonicalRoot,
        scratch,
        await directoryStamp(scratch),
        captureEnv(),
        signal
      )
      signal?.throwIfAborted()
    } catch (error) {
      if (signal?.aborted) {
        throw new DOMException('Workspace capture aborted', 'AbortError')
      }
      throw error instanceof WorkspaceCaptureError
        ? error
        : new WorkspaceCaptureError('CAPTURE_FAILED')
    }
    return await consume(result.capture)
  } finally {
    try {
      await result?.clean().catch(() => refuse('CAPTURE_FAILED'))
    } finally {
      if (heldRoot) {
        activeRoots.delete(heldRoot)
      }
    }
  }
}

type InspectedSource = Awaited<ReturnType<typeof inspectSource>>

function readInventoryForSource(
  root: string,
  source: InspectedSource,
  signal?: AbortSignal,
  stageBlob?: (oid: string, bytes: Buffer) => Promise<void>
) {
  return readWorkspaceInventory({
    root,
    signal,
    headOid: source.headOid,
    processIndex: source.index,
    git: (args, stdin) =>
      args[0] === 'check-attr'
        ? source.reader.checkedBytes(args, stdin)
        : source.reader.bytes(args, stdin),
    readUntracked: () =>
      source.reader.checkedBytes([
        'ls-files',
        '--others',
        '--exclude-standard',
        '--full-name',
        '-z'
      ]),
    ...(stageBlob && { stageBlob })
  })
}
