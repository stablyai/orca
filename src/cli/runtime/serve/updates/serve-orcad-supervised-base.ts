import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isValidAppVersion } from '../../../../shared/app-lifecycle/identity/app-version'
import { ORCAD_TEMPLATE_MANIFEST_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  parseOrcadServerTarballManifest,
  type OrcadServerTarballManifest
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { resolveForegroundOrcaExecutable } from '../../orca-app-executable'
import { resolveLocalServeRuntime } from '../startup/serve-orcad-launch'
import { PACKAGED_APP_ROOT_NAME } from '../supervision/serve-supervisor-relocation'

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
  try {
    await stat(join(appRoot, 'bin', 'orca-ide'))
    const manifest = parseOrcadServerTarballManifest(
      await readFile(join(appRoot, 'VERSION'), 'utf8')
    )
    if (manifest) {
      const build = { orcadVersion: manifest.orcadVersion, dir: join(appRoot, 'orcad') }
      const { appVersion, runtime } = manifest
      return { kind: 'tarball', appVersion, runtime, build: async () => build }
    }
  } catch {
    // Not a server tarball; it may be the desktop package.
  }
  return basename(appRoot) === PACKAGED_APP_ROOT_NAME
    ? readPackageBase(appRoot, userDataPath)
    : null
}

async function readPackageBase(
  appRoot: string,
  userDataPath: string
): Promise<SupervisedOrcadBase | null> {
  try {
    const pkg: unknown = JSON.parse(await readFile(join(appRoot, 'out', 'package.json'), 'utf8'))
    const template: unknown = JSON.parse(
      await readFile(
        join(dirname(appRoot), 'orcad-template', ORCAD_TEMPLATE_MANIFEST_FILENAME),
        'utf8'
      )
    )
    const appVersion = pkg && typeof pkg === 'object' && 'version' in pkg ? pkg.version : null
    if (typeof appVersion !== 'string' || !isValidAppVersion(appVersion)) {
      return null
    }
    const runtime =
      template && typeof template === 'object' && 'runtime' in template ? template.runtime : null
    return {
      kind: 'package',
      appVersion,
      runtime: runtime === 'standalone-bun' ? runtime : 'node',
      build: async () => {
        // The same selection that starts the package's server, so this names the build it runs.
        const selection = await resolveLocalServeRuntime({
          executable: resolveForegroundOrcaExecutable(),
          appRoot,
          userDataPath,
          usesMacUpdateHandoff: false
        })
        if (selection.kind !== 'orcad') {
          throw new Error(`the package's server could not be prepared: ${selection.reason}`)
        }
        return {
          orcadVersion: selection.version,
          dir: dirname(selection.entry || selection.runtime)
        }
      }
    }
  } catch {
    return null
  }
}
