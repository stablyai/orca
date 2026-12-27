import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isValidAppVersion } from '../../../../shared/app-lifecycle/identity/app-version'
import { ORCAD_TEMPLATE_MANIFEST_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  ORCAD_ACTIVATION_FILENAME,
  ORCAD_ACTIVATION_TRANSACTION_DIRNAME
} from '../../../../main/managed-server/orcad-serve-update-runtime'
import { SERVE_RUNTIME_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-local-serve-selection'
import {
  ORCAD_REMOTE_DIRNAME,
  parseOrcadServerTarballManifest,
  type OrcadServerTarballManifest
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { resolveForegroundOrcaExecutable } from '../../orca-app-executable'
import { resolveLocalServeRuntime } from '../startup/serve-orcad-launch'
import { errorMessage } from '../../../../shared/errors/error-message'
import { PACKAGED_APP_ROOT_NAME } from '../supervision/serve-supervisor-relocation'
import type { SupervisedOrcadBootBlocked } from './serve-orcad-slot-resolution'
import { isFileMissing } from '../../../../shared/errors/errno-code'

/** The build a supervised server falls back to: a server tarball, or the Linux desktop package that started it. */
export type SupervisedOrcadBase = {
  kind: 'tarball' | 'package'
  appVersion: string
  runtime: OrcadServerTarballManifest['runtime']
  /** The base's own orcad; a package unpacks it first, so this runs only when the base must be named or proven. */
  build: () => Promise<{ orcadVersion: string; dir: string }>
}

export async function readSupervisedOrcadBase(
  appRoot: string,
  userDataPath: string
): Promise<SupervisedOrcadBase | null> {
  // A compiled server's CLI names its own `orcad` folder as the app root; an install may have that name too.
  const roots = basename(appRoot) === 'orcad' ? [appRoot, dirname(appRoot)] : [appRoot]
  for (const root of roots) {
    try {
      await stat(join(root, 'bin', 'orca-ide'))
      const manifest = parseOrcadServerTarballManifest(
        await readFile(join(root, 'VERSION'), 'utf8')
      )
      if (manifest) {
        const build = { orcadVersion: manifest.orcadVersion, dir: join(root, 'orcad') }
        const { appVersion, runtime } = manifest
        return { kind: 'tarball', appVersion, runtime, build: async () => build }
      }
    } catch {
      // Not a server tarball; it may be the desktop package.
    }
  }
  return basename(appRoot) === PACKAGED_APP_ROOT_NAME
    ? readPackageBase(appRoot, userDataPath)
    : null
}

/** Boot selection's read: a package it cannot read blocks and retries, never boots over the record. */
export function readBootBase(
  appRoot: string,
  userDataPath: string
): Promise<SupervisedOrcadBase | SupervisedOrcadBootBlocked | null> {
  return readSupervisedOrcadBase(appRoot, userDataPath).catch((error: unknown) => ({
    kind: 'blocked',
    code: 'orcad_boot_base_unreadable',
    slot: null,
    retry: true,
    diagnostic: `The installed Orca package could not be read, so nothing was started: ${errorMessage(error)}`
  }))
}

/** Throws while the package cannot be read (an install in progress), so a committed slot is never skipped for it. */
async function readPackageBase(
  appRoot: string,
  userDataPath: string
): Promise<SupervisedOrcadBase | null> {
  const pkg: unknown = JSON.parse(await readFile(join(appRoot, 'out', 'package.json'), 'utf8'))
  const appVersion = pkg && typeof pkg === 'object' && 'version' in pkg ? pkg.version : null
  if (typeof appVersion !== 'string' || !isValidAppVersion(appVersion)) {
    throw new Error(`the installed Orca package names no valid version (${String(appVersion)}).`)
  }
  const manifest = await readFile(
    join(dirname(appRoot), 'orcad-template', ORCAD_TEMPLATE_MANIFEST_FILENAME),
    'utf8'
  ).catch(async (error: unknown) => {
    // Local builds may ship no server, so Electron serves them, unless this profile already took an update.
    if (isFileMissing(error) && !(await hasActivationState(userDataPath))) {
      return null
    }
    throw error
  })
  if (manifest === null) {
    return null
  }
  const template: unknown = JSON.parse(manifest)
  const named = template && typeof template === 'object' && 'runtime' in template
  return {
    kind: 'package',
    appVersion,
    runtime: named && template.runtime === 'standalone-bun' ? 'standalone-bun' : 'node',
    build: async () => {
      // The package's own server, whatever this profile would choose, so recovery never depends on live state.
      const selection = await resolveLocalServeRuntime({
        executable: resolveForegroundOrcaExecutable(),
        appRoot,
        userDataPath,
        usesMacUpdateHandoff: false,
        env: { ...process.env, [SERVE_RUNTIME_ENV]: 'orcad' }
      })
      if (selection.kind !== 'orcad') {
        throw new Error(`the package's server could not be prepared: ${selection.reason}`)
      }
      return { orcadVersion: selection.version, dir: dirname(selection.entry || selection.runtime) }
    }
  }
}

/** Unsure is never absent: only a confirmed-missing marker lets the package fall back to Electron. */
async function hasActivationState(userDataPath: string): Promise<boolean> {
  const remote = join(userDataPath, ORCAD_REMOTE_DIRNAME)
  const markers = [ORCAD_ACTIVATION_FILENAME, ORCAD_ACTIVATION_TRANSACTION_DIRNAME]
  const found = await Promise.all(
    markers.map((name) =>
      stat(join(remote, name)).then(
        () => true,
        (error: unknown) => {
          if (isFileMissing(error)) {
            return false
          }
          throw error
        }
      )
    )
  )
  return found.some(Boolean)
}
