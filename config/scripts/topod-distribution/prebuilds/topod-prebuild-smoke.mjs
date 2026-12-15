// Load-and-spawn smoke for one built slot, under the PINNED Node rather than the build host's.
import { chmodSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { NODE_RUNTIME_PIN } from '../../../../src/shared/node-runtime/node-runtime-pin.ts'
import {
  COMPAT_SLOT_ADDONS,
  findSlotProblems,
  isCompatSlot,
  readManifest,
<<<<<<< HEAD:config/scripts/topod-distribution/prebuilds/topod-prebuild-smoke.mjs
  slotNeedsProviderExec
} from './topod-prebuild-slot-contents.mjs'
import { TOPOD_PROVIDER_EXEC_SLOT_FILE } from '../../../../src/shared/remote-runtime/topod-distribution/topod-artifacts.ts'
=======
  slotNeedsProviderExec,
  slotNeedsTerminalHost
} from './orcad-prebuild-slot-contents.mjs'
import {
  ORCAD_PROVIDER_EXEC_SLOT_FILE,
  ORCAD_TERMINAL_HOST_FILENAME,
  ORCAD_TERMINAL_HOST_SLOT_FILE
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:config/scripts/orcad-distribution/prebuilds/orcad-prebuild-smoke.mjs
import { ensurePinnedNodeExecutable } from './pinned-node-downloads.mjs'
import { runProcessSync } from '@topo/process-host'

const require = createRequire(import.meta.url)

// Stage only slot binaries as installer does; omitting upstream prebuilds prevents fallback from disguising a broken slot.
export function stageSmokeNodePty({ slotDir, stageDir }) {
  const sourceDir = dirname(require.resolve('node-pty/package.json'))
  const nodePtyDir = join(stageDir, 'node_modules', 'node-pty')
  rmSync(stageDir, { recursive: true, force: true })
  mkdirSync(nodePtyDir, { recursive: true })
  cpSync(join(sourceDir, 'package.json'), join(nodePtyDir, 'package.json'))
  cpSync(join(sourceDir, 'lib'), join(nodePtyDir, 'lib'), { recursive: true })
  cpSync(slotDir, join(nodePtyDir, 'build', 'Release'), { recursive: true })
  const helper = join(nodePtyDir, 'build', 'Release', 'spawn-helper')
  if (existsSync(helper)) {
    chmodSync(helper, 0o755)
  }
  return nodePtyDir
}

/** stageSmokeNodePty copies the whole slot into build/Release, compat addons included. */
function compatAddonPaths(slot, nodePtyDir) {
  return isCompatSlot(slot)
    ? Object.keys(COMPAT_SLOT_ADDONS).map((file) =>
        join(nodePtyDir, 'build', 'Release', ...file.split('/'))
      )
    : []
}

export async function runTopodPrebuildSmoke({ slot, prebuildsDir }) {
  const problems = findSlotProblems(readManifest(prebuildsDir), prebuildsDir, [slot])
  if (problems.length > 0) {
    throw new Error(`[topod-prebuilds] cannot smoke ${slot}: ${problems.join('; ')}`)
  }
  const node = await ensurePinnedNodeExecutable({ target: slot })
  const stageDir = join(prebuildsDir, '..', 'orcad-prebuild-smoke', slot)
  const nodePtyDir = stageSmokeNodePty({
    slotDir: join(prebuildsDir, slot),
<<<<<<< HEAD:config/scripts/topod-distribution/prebuilds/topod-prebuild-smoke.mjs
    stageDir: join(prebuildsDir, '..', 'topod-prebuild-smoke', slot)
=======
    stageDir
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:config/scripts/orcad-distribution/prebuilds/orcad-prebuild-smoke.mjs
  })
  const result = runProcessSync({
    program: node,
    args: [
      join(import.meta.dirname, 'topod-prebuild-smoke-child.cjs'),
      nodePtyDir,
      NODE_RUNTIME_PIN.version,
      ...compatAddonPaths(slot, nodePtyDir)
    ],
    timeoutMs: 60_000
  })
  process.stdout.write(result.stdout)
  process.stderr.write(result.stderr)
  if (result.code !== 0) {
    throw new Error(
      `[topod-prebuilds] ${slot} smoke failed under pinned Node ${NODE_RUNTIME_PIN.version} (exit ${result.code}${result.timedOut ? ', timed out' : ''})`
    )
  }
  if (slotNeedsProviderExec(slot)) {
    smokeProviderExec(slot, join(prebuildsDir, slot, ...TOPOD_PROVIDER_EXEC_SLOT_FILE.split('/')))
  }
  if (slotNeedsTerminalHost(slot)) {
    smokeTerminalHost(
      join(prebuildsDir, slot, ...ORCAD_TERMINAL_HOST_SLOT_FILE.split('/')),
      stageDir
    )
  }
  console.log(
    `[topod-prebuilds] ${slot} loads and spawns under pinned Node ${NODE_RUNTIME_PIN.version}`
  )
}

function smokeTerminalHost(source, stageDir) {
  const {
    verifyPackagedRustTerminalHostBoots
  } = require('../../desktop-distribution/runtime-verification/verify-packaged-rust-terminal-host.cjs')
  const staged = join(stageDir, ...ORCAD_TERMINAL_HOST_FILENAME.split('/'))
  mkdirSync(dirname(staged), { recursive: true })
  cpSync(source, staged)
  chmodSync(staged, 0o755)
  verifyPackagedRustTerminalHostBoots(stageDir, { required: true })
}

// Exit 64 is its own argv refusal, so the slot's loader and libc ran it on this host.
function smokeProviderExec(slot, helper) {
  chmodSync(helper, 0o755)
  const result = runProcessSync({ program: helper, args: [], timeoutMs: 10_000 })
  if (result.code !== 64) {
    throw new Error(
      `[topod-prebuilds] ${slot} provider exec helper did not run (exit ${result.code}${result.timedOut ? ', timed out' : ''})`
    )
  }
}
