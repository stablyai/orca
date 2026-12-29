import { isAbsolute, relative, sep } from 'node:path'

/** Holds the server's ready line with the pairing secret; empty again after each start. */
export const CONTAINER_READY_FILE = '/run/orca/ready.json'

const SERVER_SOURCE = '/opt/orca-source'
const SERVER_COPY = '/opt/orca'

export type ContainerRunSpec = {
  name: string
  image: string
  port: number
  cpus: number
  memoryGb: number
  homeDir: string
  /** Repos, their worktrees and the folder for new worktrees; mounted at the same path as on the Mac. */
  projectFolders: readonly string[]
  /** `serverDir` is one server version; `nodeDir` holds the pinned Node executable `nodeName`. */
  server: { serverDir: string; nodeDir: string; nodeName: string; nodeSha256: string }
  gitConfig: readonly (readonly [key: string, value: string])[]
}

export function isInsideFolder(path: string, folder: string): boolean {
  const rel = relative(folder, path)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/** The project folders without those that lie in another one. Throws for a folder that would expose the home folder. */
export function projectMounts(folders: readonly string[], homeDir: string): string[] {
  for (const folder of folders) {
    if (!isAbsolute(folder) || isInsideFolder(homeDir, folder)) {
      throw new Error(`A container cannot use ${folder}, because it contains your home folder.`)
    }
    if (folder.includes(':')) {
      throw new Error(`A container cannot use ${folder}, because the path contains a colon.`)
    }
  }
  const unique = [...new Set(folders)]
  return unique.filter(
    (folder) => !unique.some((other) => other !== folder && isInsideFolder(folder, other))
  )
}

export function containerRunArgs(spec: ContainerRunSpec): string[] {
  const { serverDir, nodeDir, nodeName, nodeSha256 } = spec.server
  const nodeTarget = `runtimes/node-${nodeSha256}/bin`
  const gitConfig = [['safe.directory', '*'] as const, ...spec.gitConfig]
  const env = [
    // Claude refuses full access as root without it.
    'IS_SANDBOX=1',
    'ORCA_USER_DATA=/root/.orca',
    `GIT_CONFIG_COUNT=${gitConfig.length}`,
    ...gitConfig.flatMap(([key, value], index) => [
      `GIT_CONFIG_KEY_${index}=${key}`,
      `GIT_CONFIG_VALUE_${index}=${value}`
    ])
  ]
  // The copy keeps a running server intact when Orca deletes old server versions on the Mac.
  const start = [
    'set -e',
    `rm -rf ${SERVER_COPY}`,
    `cp -R ${SERVER_SOURCE} ${SERVER_COPY}`,
    `exec ${SERVER_COPY}/${nodeTarget}/${nodeName} ${SERVER_COPY}/orcad/orcad.js --json` +
      ` --bind 0.0.0.0 --port 6768 --pairing-address 127.0.0.1 > ${CONTAINER_READY_FILE}`
  ].join('\n')
  return [
    'run',
    '--detach',
    '--init',
    '--name',
    spec.name,
    '--cpus',
    String(spec.cpus),
    '--memory',
    `${spec.memoryGb}G`,
    '--publish',
    `127.0.0.1:${spec.port}:6768`,
    '--tmpfs',
    '/run/orca',
    '--volume',
    `${spec.name}-data:/root`,
    '--volume',
    `${serverDir}:${SERVER_SOURCE}/orcad:ro`,
    '--volume',
    `${nodeDir}:${SERVER_SOURCE}/${nodeTarget}:ro`,
    ...projectMounts(spec.projectFolders, spec.homeDir).flatMap((folder) => [
      '--volume',
      `${folder}:${folder}`
    ]),
    ...env.flatMap((entry) => ['--env', entry]),
    '--entrypoint',
    '/bin/sh',
    spec.image,
    '-c',
    start
  ]
}
