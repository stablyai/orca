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
  slotNeedsProviderExec
} from './orcad-prebuild-slot-contents.mjs'
import {
  ORCAD_PROVIDER_EXEC_SLOT_FILE,
  ORCAD_TERMINAL_HOST_FILENAME
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import { ensurePinnedNodeExecutable } from './pinned-node-downloads.mjs'
import { runProcessSync } from '@orca/process-host'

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

export async function runOrcadPrebuildSmoke({ slot, prebuildsDir }) {
  const problems = findSlotProblems(readManifest(prebuildsDir), prebuildsDir, [slot])
  if (problems.length > 0) {
    throw new Error(`[orcad-prebuilds] cannot smoke ${slot}: ${problems.join('; ')}`)
  }
  const node = await ensurePinnedNodeExecutable({ target: slot })
  const nodePtyDir = stageSmokeNodePty({
    slotDir: join(prebuildsDir, slot),
    stageDir: join(prebuildsDir, '..', 'orcad-prebuild-smoke', slot)
  })
  const result = runProcessSync({
    program: node,
    args: [
      join(import.meta.dirname, 'orcad-prebuild-smoke-child.cjs'),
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
      `[orcad-prebuilds] ${slot} smoke failed under pinned Node ${NODE_RUNTIME_PIN.version} (exit ${result.code}${result.timedOut ? ', timed out' : ''})`
    )
  }
  if (slotNeedsProviderExec(slot)) {
    smokeProviderExec(slot, join(prebuildsDir, slot, ...ORCAD_PROVIDER_EXEC_SLOT_FILE.split('/')))
    const terminalHost = runProcessSync({
      program: join(prebuildsDir, slot, ...ORCAD_TERMINAL_HOST_FILENAME.split('/')),
      args: ['--version'],
      timeoutMs: 10_000
    })
    if (terminalHost.code !== 0 || !terminalHost.stdout.startsWith('orca-terminal-host ')) {
      throw new Error(`[orcad-prebuilds] ${slot} terminal host did not run: ${terminalHost.stderr}`)
    }
    process.stdout.write(terminalHost.stdout)
  }
  console.log(
    `[orcad-prebuilds] ${slot} loads and spawns under pinned Node ${NODE_RUNTIME_PIN.version}`
  )
}

// Exit 64 is its own argv refusal, so the slot's loader and libc ran it on this host.
function smokeProviderExec(slot, helper) {
  chmodSync(helper, 0o755)
  const result = runProcessSync({ program: helper, args: [], timeoutMs: 10_000 })
  if (result.code !== 64) {
    throw new Error(
      `[orcad-prebuilds] ${slot} provider exec helper did not run (exit ${result.code}${result.timedOut ? ', timed out' : ''})`
    )
  }
}
