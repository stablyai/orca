#!/usr/bin/env node

import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
  ORCAD_NODE_PTY_DIR,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_PROVIDER_EXEC_FILENAME,
  ORCAD_PROVIDER_EXEC_SLOT_FILE,
  ORCAD_SERVER_TARGET_FILENAME,
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  ORCAD_TEMPLATE_TARGETS_DIR,
  isOrcadExecutableArtifact,
  orcadNodePtySlotFiles,
  orcadTemplateCommonFilenames,
  orcadTemplateTargetFilenames
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import {
  isOrcadNativeBinaryArtifact,
  orcadStandaloneTemplateCommonFilenames,
  orcadStandaloneTemplateTargetFilenames
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts.ts'
import { orcadAgentBrowserNativeName } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-agent-browser-name.ts'
import {
  COMPAT_SERVER_TARGET_BASES,
  COMPAT_SERVER_TARGETS,
  ORCAD_TEMPLATE_TARGETS,
  pinnedNodeRuntimeAsset
} from '../../../../src/shared/node-runtime/node-runtime-pin.ts'
import { buildOrcadNode } from '../prebuilds/build-orcad-node.mjs'
import { ORCAD_PREBUILDS_DIR } from '../prebuilds/build-orcad-prebuilds.mjs'
import {
  COMPAT_SLOT_ADDONS,
  findCompatAddonGaps,
  findSlotProblems,
  readManifest
} from '../prebuilds/orcad-prebuild-slot-contents.mjs'
import { runProcess } from '@orca/process-host'
import { verifyPackagedOrcadTemplate } from './verify-packaged-orcad-template.cjs'
import { readOrcadMobileWebAssetFilenames } from '../server-bundle/orcad-mobile-web-bundle.mjs'
import { assertNotDarkBuild, darkBuildMarkers } from '../../../dark-build-switches.cjs'
import { verifyNativeBinaryFormat } from '../../native-build/native-binary-format.mjs'
import glibcVerification from '../../native-build/linux/verify-linux-glibc-floor.cjs'

const root = resolve(import.meta.dirname, '../../../..')
const outputDir = join(root, 'out', 'orcad-template')
const buildDir = join(root, 'out', '.orcad-template-build')

function copy(source, destination, executable = false) {
  mkdirSync(dirname(destination), { recursive: true })
  copyFileSync(source, destination)
  if (executable && process.platform !== 'win32') {
    chmodSync(destination, 0o755)
  }
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

const isStandaloneBunMode =
  process.argv.includes('--standalone-bun') ||
  process.env.ORCA_ORCAD_STANDALONE_BUN === '1' ||
  process.env.ORCA_ORCAD_STANDALONE_BUN === 'true'

function prebuiltSlotsDir() {
  const index = process.argv.indexOf('--prebuilt-slots-dir')
  if (index !== -1 && process.argv[index + 1]) {
    return resolve(process.argv[index + 1])
  }
  return process.env.ORCAD_PREBUILT_SLOTS_DIR ? resolve(process.env.ORCAD_PREBUILT_SLOTS_DIR) : null
}

/** One full package per target; Node mode needs out/orcad-prebuilds, standalone Bun mode compiles via Bun or reuses prebuilt slots. */
async function buildTargetPackage(target, sharedJavaScript) {
  const prebuiltRoot = prebuiltSlotsDir()
  if (isStandaloneBunMode && prebuiltRoot) {
    const prebuiltSlot = join(prebuiltRoot, target)
    if (existsSync(prebuiltSlot)) {
      return prebuiltSlot
    }
  }
  const packageDir = join(buildDir, target, 'orcad')
  // A checkout can keep drivers for local Chromium serve. Desktop uses the app's copy.
  const env = {
    ...process.env,
    ORCAD_OMIT_AGENT_BROWSER: process.env.ORCAD_OMIT_AGENT_BROWSER ?? '1'
  }
  if (!isStandaloneBunMode) {
    await buildOrcadNode({ target, outputDir: packageDir, sharedJavaScript, env })
    return packageDir
  }
  const scriptPath = join(
    root,
    'config/scripts/orcad-distribution/server-bundle/build-orcad-bun.mjs'
  )
  const result = await runProcess({
    program: process.execPath,
    args: [
      '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
      scriptPath,
      '--target',
      target,
      '--out-dir',
      packageDir
    ],
    cwd: root,
    env,
    stdio: 'inherit',
    timeoutMs: null
  })
  if (result.code !== 0) {
    throw new Error(`orcad ${target} package build failed with exit ${result.code ?? 'unknown'}`)
  }
  return packageDir
}

async function buildTargetPackagesInParallel(targets, concurrency = 4) {
  const packages = {}
  const queue = [...targets]
  // Only a successful build in this fresh directory can supply the common Node JavaScript.
  let sharedJavaScript
  if (!isStandaloneBunMode && queue.length > 1) {
    const first = queue.shift()
    sharedJavaScript = await buildTargetPackage(first)
    packages[first] = sharedJavaScript
  }
  let failure = null
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    // Why no early throw: exiting while siblings still write buildDir would orphan them into a retry.
    while (queue.length > 0 && !failure) {
      const target = queue.shift()
      try {
        packages[target] = await buildTargetPackage(target, sharedJavaScript)
      } catch (error) {
        failure ??= error
      }
    }
  })
  await Promise.all(workers)
  if (failure) {
    throw failure
  }
  return packages
}

function stageTarget(target, packageDir) {
  const destination = join(outputDir, ORCAD_TEMPLATE_TARGETS_DIR, target)
  const files = {}
  const [targetPlatform, targetArch, targetLibc] = target.split('-')
  const formatOptions = targetLibc ? { libc: targetLibc } : {}
  const targetFilenames = isStandaloneBunMode
    ? orcadStandaloneTemplateTargetFilenames(target)
    : orcadTemplateTargetFilenames(target)
  for (const filename of targetFilenames) {
    const staged = join(destination, ...filename.split('/'))
    const executable = isOrcadExecutableArtifact(filename)
    copy(join(packageDir, ...filename.split('/')), staged, executable)
    if (isOrcadNativeBinaryArtifact(filename)) {
      verifyNativeBinaryFormat(staged, targetPlatform, targetArch, formatOptions)
    }
    files[filename] = sha256(staged)
  }
  const browserName = orcadAgentBrowserNativeName(
    targetPlatform,
    targetArch,
    target.endsWith('-musl') ? 'musl' : 'glibc'
  )
  const browserSource = join(packageDir, browserName)
  if (!existsSync(browserSource)) {
    return { files }
  }
  const browserDestination = join(destination, browserName)
  copy(browserSource, browserDestination, true)
  // agent-browser has no win32-arm64 build; Windows ARM64 runs the x64 one.
  const browserArch = targetPlatform === 'win32' ? 'x64' : targetArch
  verifyNativeBinaryFormat(browserDestination, targetPlatform, browserArch, formatOptions)
  return { files, browserName, browserSha256: sha256(browserDestination) }
}

// Allow partial CI --targets only; shipped templates require every target.
export function requestedTemplateTargets(argv = process.argv) {
  const index = argv.indexOf('--targets')
  if (index === -1) {
    return ORCAD_TEMPLATE_TARGETS
  }
  const targets = (argv[index + 1] ?? '').split(',').filter(Boolean)
  const unknown = targets.filter((target) => !ORCAD_TEMPLATE_TARGETS.includes(target))
  if (targets.length === 0 || unknown.length > 0) {
    throw new Error(
      `--targets needs a comma-separated subset of ${ORCAD_TEMPLATE_TARGETS.join(',')}; got ${argv[index + 1] ?? 'nothing'}`
    )
  }
  return [...new Set(targets)]
}

// Compat target reuses base package with slot addons/runtime marker swapped; omit missing slots so rung B reports unavailable.
function stageCompatTarget(compat, basePackageDir) {
  const problems = findSlotProblems(readManifest(ORCAD_PREBUILDS_DIR), ORCAD_PREBUILDS_DIR, [
    compat
  ])
  if (problems.length > 0) {
    process.stdout.write(
      `[build-orcad-template] skipping compat target ${compat}: ${problems.join('; ')}\n`
    )
    return null
  }
  const destination = join(outputDir, ORCAD_TEMPLATE_TARGETS_DIR, compat)
  const slotFiles = new Map([
    ...orcadNodePtySlotFiles(compat).map((file) => [
      `${ORCAD_NODE_PTY_DIR}/build/Release/${file}`,
      join(ORCAD_PREBUILDS_DIR, compat, ...file.split('/'))
    ]),
    ...Object.entries(COMPAT_SLOT_ADDONS).map(([file, shipped]) => [
      shipped,
      join(ORCAD_PREBUILDS_DIR, compat, ...file.split('/'))
    ]),
    [
      ORCAD_PROVIDER_EXEC_FILENAME,
      join(ORCAD_PREBUILDS_DIR, compat, ...ORCAD_PROVIDER_EXEC_SLOT_FILE.split('/'))
    ]
  ])
  // Why fatal: the base binary would pass every check here and fail only on a compat host.
  const gaps = findCompatAddonGaps(orcadTemplateTargetFilenames(compat), slotFiles)
  if (gaps.length > 0) {
    throw new Error(`compat target ${compat} would ship base-target addons: ${gaps.join(', ')}`)
  }
  const files = {}
  for (const filename of orcadTemplateTargetFilenames(compat)) {
    const staged = join(destination, ...filename.split('/'))
    if (filename === ORCAD_SERVER_TARGET_FILENAME) {
      mkdirSync(dirname(staged), { recursive: true })
      writeFileSync(staged, `${compat}\n`)
    } else if (filename === ORCAD_NODE_RUNTIME_MARKER_FILENAME) {
      mkdirSync(dirname(staged), { recursive: true })
      writeFileSync(staged, `${pinnedNodeRuntimeAsset(compat).executableSha256}\n`)
    } else {
      const source = slotFiles.get(filename) ?? join(basePackageDir, ...filename.split('/'))
      copy(source, staged, isOrcadExecutableArtifact(filename))
    }
    files[filename] = sha256(staged)
  }
  return { files }
}

/**
 * `--dark-test-template` lets a dark switch through for test servers only; the template then
 * carries the switch's marker, which packaging refuses.
 */
export function assertTemplateBuildAllowed(argv = process.argv, env = process.env) {
  if (!argv.includes('--dark-test-template')) {
    // The template is what releases ship as the server; a dark build must never become one.
    assertNotDarkBuild([], env)
  }
}

async function compilerBunVersion() {
  const { stdout } = await runProcess({
    program: process.env.ORCAD_BUN_EXECUTABLE ?? 'bun',
    args: ['--version'],
    env: process.env
  })
  return stdout.trim()
}

function sameBytes(left, right) {
  return sha256(left) === sha256(right)
}

async function main() {
  assertTemplateBuildAllowed()
  const templateTargets = requestedTemplateTargets()
  rmSync(buildDir, { recursive: true, force: true })
  const packages = await buildTargetPackagesInParallel(templateTargets)
  rmSync(outputDir, { recursive: true, force: true })
  mkdirSync(outputDir, { recursive: true })
  const [firstTarget] = templateTargets
  // Every package carries the same page: its manifest is a common file, checked byte for byte below.
  const mobileWebAssets = readOrcadMobileWebAssetFilenames(packages[firstTarget])
  const commonArtifacts = isStandaloneBunMode
    ? orcadStandaloneTemplateCommonFilenames(mobileWebAssets)
    : orcadTemplateCommonFilenames(mobileWebAssets)
  for (const filename of commonArtifacts) {
    const source = join(packages[firstTarget], ...filename.split('/'))
    // Why check every target: the template keeps one copy, so a per-target difference would ship wrong bytes.
    for (const target of templateTargets) {
      if (!sameBytes(source, join(packages[target], ...filename.split('/')))) {
        throw new Error(`${filename} differs between ${firstTarget} and ${target} packages`)
      }
    }
    copy(source, join(outputDir, ...filename.split('/')), isOrcadExecutableArtifact(filename))
  }
  const targets = Object.fromEntries(
    templateTargets.map((target) => [target, stageTarget(target, packages[target])])
  )
  // A partial CI template stages a compat target only beside its base target (Node-only).
  if (!isStandaloneBunMode) {
    for (const compat of COMPAT_SERVER_TARGETS.filter((candidate) =>
      templateTargets.includes(COMPAT_SERVER_TARGET_BASES[candidate])
    )) {
      const staged = stageCompatTarget(compat, packages[COMPAT_SERVER_TARGET_BASES[compat]])
      if (staged) {
        targets[compat] = staged
      }
    }
  }
  let targetAliases
  if (isStandaloneBunMode) {
    if (process.platform === 'linux') {
      for (const target of Object.keys(targets)) {
        if (target.startsWith('linux-') && target.endsWith('-glibc')) {
          const [, arch] = target.split('-')
          glibcVerification.verifyLinuxGlibcFloor(
            join(outputDir, ORCAD_TEMPLATE_TARGETS_DIR, target),
            {
              targetArch: arch,
              glibcFloor: glibcVerification.SERVER_SLOT_GLIBC_FLOOR
            }
          )
        }
      }
    }
    if (Object.hasOwn(targets, 'linux-x64-glibc')) {
      // Alias linux-x64-glibc217 -> linux-x64-glibc only when every ELF in linux-x64-glibc passes the glibc 2.17 floor.
      const linuxX64Dir = join(outputDir, ORCAD_TEMPLATE_TARGETS_DIR, 'linux-x64-glibc')
      const compatPrebuildsPresent = existsSync(
        join(root, 'out', 'orcad-prebuilds', 'linux-x64-glibc217')
      )
      let meetsGlibc217 = false
      try {
        glibcVerification.verifyLinuxGlibcFloor(linuxX64Dir, {
          targetArch: 'x64',
          glibcFloor: glibcVerification.COMPAT_SLOT_GLIBC_FLOOR
        })
        meetsGlibc217 = true
      } catch (error) {
        if (compatPrebuildsPresent) {
          throw new Error(
            `[build-orcad-template] linux-x64-glibc standalone Bun slot failed glibc 2.17 floor despite compat prebuilds: ${error instanceof Error ? error.message : String(error)}`
          )
        }
        process.stdout.write(
          `[build-orcad-template] omitting linux-x64-glibc217 alias (base slot requires newer glibc): ${error instanceof Error ? error.message : String(error)}\n`
        )
      }
      if (meetsGlibc217) {
        targetAliases = { 'linux-x64-glibc217': 'linux-x64-glibc' }
      }
    }
  }
  const commonSha256 = Object.fromEntries(
    commonArtifacts.map((filename) => [filename, sha256(join(outputDir, filename))])
  )
  const manifestPayload = isStandaloneBunMode
    ? {
        schemaVersion: 6,
        runtime: 'standalone-bun',
        // Prebuilt slots do not say which Bun compiled them, and an unnamed Bun is never offered to a host.
        ...(prebuiltSlotsDir() ? {} : { bunVersion: await compilerBunVersion() }),
        commonSha256,
        targets,
        ...(targetAliases ? { targetAliases } : {})
      }
    : { schemaVersion: 3, commonSha256, targets }
  writeFileSync(
    join(outputDir, ORCAD_TEMPLATE_MANIFEST_FILENAME),
    `${JSON.stringify(manifestPayload, null, 2)}\n`
  )
  verifyPackagedOrcadTemplate(join(root, 'out'), templateTargets)
  // Outside the manifest, so deploys never copy it; it marks the whole template as test-only.
  for (const marker of darkBuildMarkers()) {
    writeFileSync(join(outputDir, marker.fileName), marker.text)
  }
  rmSync(buildDir, { recursive: true, force: true })
  process.stdout.write(`[build-orcad-template] ok — ${Object.keys(targets).length} targets\n`)
}

if (process.argv[1]?.endsWith('build-orcad-template.mjs')) {
  await main()
}
