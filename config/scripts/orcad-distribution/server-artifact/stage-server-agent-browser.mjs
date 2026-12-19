import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ORCAD_TEMPLATE_TARGETS_DIR } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import {
  agentBrowserDependencyBinaryPath,
  orcadAgentBrowserNativeName
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-agent-browser-name.ts'
import { verifyNativeBinaryFormat } from '../../native-build/native-binary-format.mjs'

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** Stages the target's agent-browser driver into a server slot, from the template or the checkout dependency. */
export function stageServerAgentBrowser({
  templateDir,
  target,
  targetManifest,
  slotDir,
  dependencyRoot
}) {
  const [targetPlatform, targetArch, targetLibc] = target.split('-')
  const libc = targetLibc === 'musl' ? 'musl' : 'glibc'
  const browserName = orcadAgentBrowserNativeName(targetPlatform, targetArch, libc)
  if (targetManifest.browserName && targetManifest.browserName !== browserName) {
    throw new Error(
      `Server template ${target} names browser ${targetManifest.browserName}; expected ${browserName}`
    )
  }
  const templateBrowser = join(templateDir, ORCAD_TEMPLATE_TARGETS_DIR, target, browserName)
  const fromTemplate =
    targetManifest.browserName === browserName &&
    !targetManifest.packagedBrowser &&
    existsSync(templateBrowser)
  const source = fromTemplate
    ? templateBrowser
    : join(dependencyRoot, ...agentBrowserDependencyBinaryPath(targetPlatform, targetArch, libc))
  if (!existsSync(source)) {
    throw new Error(
      `Server artifact ${target} requires the agent-browser driver, but ${source} is missing; install dependencies before packing`
    )
  }
  const destination = join(slotDir, browserName)
  if (fromTemplate) {
    if (!targetManifest.browserSha256) {
      throw new Error(`Server template ${target} browser driver has no browserSha256`)
    }
    const actual = sha256(source)
    if (actual !== targetManifest.browserSha256) {
      throw new Error(
        `Server template ${target} browser driver hashed ${actual}; the manifest expects ${targetManifest.browserSha256}`
      )
    }
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(source, destination)
  } else {
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(source, destination)
  }
  chmodSync(destination, 0o755)
  verifyNativeBinaryFormat(
    destination,
    targetPlatform,
    targetArch,
    targetLibc ? { libc: targetLibc } : {}
  )
  return browserName
}
