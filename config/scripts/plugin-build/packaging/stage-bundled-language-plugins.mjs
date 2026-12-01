import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { x as extractTar } from 'tar'
import { orcadTypescriptServerCommand } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import {
  ORCAD_TYPESCRIPT_NAVIGATION_PLUGIN_KEY,
  ORCAD_TYPESCRIPT_STANDARD_LIBRARIES
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-typescript-plugin-artifacts.ts'
import {
  lockedNpmArchiveIdentity,
  materializeLockedNpmArchive,
  parseLockedNpmPackages
} from '../../package-manager/lockfile-contracts/locked-npm-archive.mjs'
import { hashPackagedPluginTree } from '../../desktop-distribution/runtime-verification/verify-packaged-plugin-resources.cjs'
import { isDirectInvocation } from '../../tool-invocation/script-entry-detection.mjs'

const root = resolve(import.meta.dirname, '../../../..')
const manifestSource = join(
  root,
  'resources/plugins/bundled-sources/typescript-navigation/orca-plugin.json'
)
const themesSource = join(root, 'resources/plugins/launch')
const require = createRequire(import.meta.url)
const typescriptManifest = require.resolve('typescript/package.json')
const typescriptRequire = createRequire(typescriptManifest)
const typescriptVersion = '7.0.2'
const archiveLimit = 50 * 1024 * 1024

function installedPackage(name) {
  try {
    const packageJson = typescriptRequire.resolve(`${name}/package.json`)
    const { version } = typescriptRequire(packageJson)
    if (version === typescriptVersion) {
      return dirname(packageJson)
    }
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') {
      throw error
    }
  }
  return null
}

async function stageTargetServer(name, filename, executable) {
  const installed = installedPackage(name)
  if (installed) {
    copyFileSync(join(installed, 'lib', filename), executable)
    return
  }
  const packages = parseLockedNpmPackages(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'))
  const archive = lockedNpmArchiveIdentity(packages, name, typescriptVersion)
  const cache = join(root, 'out', '.orcad-typescript', typescriptVersion, name.split('/').at(-1))
  const archivePath = join(cache, 'package.tgz')
  await materializeLockedNpmArchive({ archivePath, ...archive, sizeLimit: archiveLimit })
  const member = `package/lib/${filename}`
  await extractTar({
    file: archivePath,
    cwd: dirname(executable),
    strip: 2,
    strict: true,
    filter: (path, entry) => path === member && entry.type === 'File'
  })
}

function standardLibrarySource() {
  const host = installedPackage(`@typescript/typescript-${process.platform}-${process.arch}`)
  if (!host) {
    throw new Error(
      `Install the locked TypeScript ${typescriptVersion} package for this build host`
    )
  }
  const files = readdirSync(join(host, 'lib'))
    .filter((file) => file.endsWith('.d.ts'))
    .sort()
  if (files.join('\n') !== ORCAD_TYPESCRIPT_STANDARD_LIBRARIES.join('\n')) {
    throw new Error('TypeScript standard libraries do not match the orcad artifact inventory')
  }
  return host
}

export async function stageBundledTypeScriptPlugin(
  launchRoot,
  { target = `${process.platform}-${process.arch}`, includeThemes = false, signExecutable } = {}
) {
  const [platform, architecture] = target.split('-')
  const command = orcadTypescriptServerCommand(target)
  const filename = command.split('/').at(-1)
  const hostPackage = standardLibrarySource()
  const pluginRoot = join(launchRoot, ORCAD_TYPESCRIPT_NAVIGATION_PLUGIN_KEY)
  const executable = join(pluginRoot, ...command.split('/'))
  rmSync(pluginRoot, { force: true, recursive: true })
  mkdirSync(dirname(executable), { recursive: true })
  await stageTargetServer(
    `@typescript/typescript-${platform}-${architecture}`,
    filename,
    executable
  )
  if (platform !== 'win32') {
    chmodSync(executable, 0o755)
  }
  for (const library of ORCAD_TYPESCRIPT_STANDARD_LIBRARIES) {
    copyFileSync(join(hostPackage, 'lib', library), join(pluginRoot, 'bin', library))
  }
  for (const filename of ['LICENSE', 'NOTICE.txt']) {
    copyFileSync(join(hostPackage, filename), join(pluginRoot, filename))
  }
  const manifest = JSON.parse(readFileSync(manifestSource, 'utf8'))
  manifest.contributes.languageServers[0].command = command
  writeFileSync(join(pluginRoot, 'orca-plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  await signExecutable?.(executable)

  if (includeThemes) {
    cpSync(themesSource, launchRoot, { recursive: true })
  }
  const original = includeThemes
    ? JSON.parse(readFileSync(join(launchRoot, 'bundled-plugins.json'), 'utf8'))
    : { version: 1, plugins: [] }
  original.plugins.push({
    pluginKey: ORCAD_TYPESCRIPT_NAVIGATION_PLUGIN_KEY,
    path: ORCAD_TYPESCRIPT_NAVIGATION_PLUGIN_KEY,
    contentHash: hashPackagedPluginTree(pluginRoot)
  })
  writeFileSync(join(launchRoot, 'bundled-plugins.json'), `${JSON.stringify(original, null, 2)}\n`)
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  await stageBundledTypeScriptPlugin(join(root, 'out/plugins/launch'), { includeThemes: true })
}
