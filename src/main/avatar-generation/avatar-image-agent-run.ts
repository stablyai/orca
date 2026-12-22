// One short, separate agent run that makes a single avatar image, outside the user's chats.
import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type {
  AvatarGenerationFailure,
  AvatarImageAgent,
  GeneratedAvatarImage
} from '../../shared/avatar-generation/avatar-generation-contract'
import * as grok from '../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { removeTree } from '../../shared/file-write/windows-transient-lock-removal'
import {
  findSourceControlAgentBinary,
  spawnSourceControlAgent
} from '../text-generation/execution/source-control-agent-launch'
import { killSourceControlAgentProcess } from '../text-generation/execution/source-control-agent-termination'
import {
  cleanupOwnedAntigravityConversations,
  readOwnedAntigravityAvatarImage
} from './antigravity-avatar-conversation-cleanup'
import {
  resolveVerifiedAntigravityRoots as roots,
  resolveContainedAntigravityConversationDir as conversation,
  ownedAntigravityConversationIds,
  snapshotAntigravityPreRun,
  type AntigravityPreRunSnapshot
} from './antigravity-avatar-conversation-containment'
import {
  containedAvatarImagesIn,
  containedAvatarImagesInDirectory,
  isStrictDescendant,
  readContainedAvatarImage
} from './avatar-image-file-read'
import {
  agentReplyText,
  avatarRunFailure,
  codexThreadId,
  grokImagePaths
} from './avatar-image-agent-output'

import { agentArgs, PROMPT_FILE } from './avatar-image-agent-args'
import { systemAvatarInputs, readIsolatedAvatar } from '../antigravity/native-account-host'
import { agyDiscoveryFolder } from '../antigravity/agy-discovery-home'
import { resolveAgyAvatarSource } from '../antigravity/profiles/agy-profile-launch'
import { profileDirectoryIdentity as directoryId } from '../antigravity/profiles/antigravity-profile-paths'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { VaultLockedError, DamagedVault } from '../antigravity/profiles/antigravity-profile-upgrade'
import { managedAgyHeadlessLaunch } from '../antigravity/profiles/agy-headless-launch'

// Image tools take 30 to 60 s; a stuck run is stopped well before the user gives up on it.
const AVATAR_RUN_TIMEOUT_MS = 4 * 60_000
const MAX_OUTPUT_CHARS = 2 * 1024 * 1024

type AgentExit =
  | { kind: 'exit'; code: number | null; stdout: string; stderr: string }
  | { kind: 'timed-out'; stdout: string }
  | { kind: 'error'; stdout: string }

export type AvatarRunOutcome =
  | { ok: true; image: GeneratedAvatarImage }
  | { ok: false; error: AvatarGenerationFailure }

const AGENT_BINARIES: Record<AvatarImageAgent, string> = {
  codex: 'codex',
  grok: 'grok',
  antigravity: 'agy'
}

function codexImagesDir(stdout: string, env: NodeJS.ProcessEnv | undefined): string | null {
  const threadId = codexThreadId(stdout)
  // The child's own env decides its home: a prepared env may drop an inherited CODEX_HOME.
  const childEnv = env ?? process.env
  const codexHome = childEnv.CODEX_HOME ?? join(childEnv.HOME ?? homedir(), '.codex')
  return threadId ? join(codexHome, 'generated_images', threadId) : null
}

/** Grok files each run's session (history and image) under its cwd, which here is the temp folder. */
async function grokRunSessionDirs(
  cwd: string,
  env: NodeJS.ProcessEnv | undefined
): Promise<string[]> {
  const sessions = grok.resolveGrokSessionsDir(env ?? process.env)
  const roots = new Set([sessions, await realpath(sessions).catch(() => sessions)])
  const names = new Set([cwd, await realpath(cwd).catch(() => cwd)])
  return [...roots].flatMap((root) =>
    [...names].flatMap((path) => {
      const name = grok.grokEncodedCwdDirName(path)
      return name ? [join(root, name)] : []
    })
  )
}

async function readGeneratedImage(
  agent: AvatarImageAgent,
  stdout: string,
  env: NodeJS.ProcessEnv | undefined,
  grokSessionDirs: string[],
  antigravitySnapshot: AntigravityPreRunSnapshot | null,
  antigravityOwnedIds: readonly string[]
): Promise<GeneratedAvatarImage | null> {
  if (agent === 'grok') {
    const path = grokImagePaths(stdout).at(-1)
    if (!path || !isAbsolute(path)) {
      return null
    }
    // Read only what this run saved in its own session folder, whatever a reply claims.
    const real = await realpath(path).catch(() => null)
    const matchedDir = real ? grokSessionDirs.find((dir) => isStrictDescendant(dir, real)) : null
    const realRoot = matchedDir ? await realpath(matchedDir).catch(() => null) : null
    if (!real || !realRoot || !isStrictDescendant(realRoot, real)) {
      return null
    }
    return readContainedAvatarImage({ path: real, rootDir: realRoot }).catch(() => null)
  }
  if (agent === 'antigravity') {
    if (antigravitySnapshot?.ok && agyProfileRoutingEnabled()) {
      const start = antigravitySnapshot.startedAtMs
      const root = (await roots(antigravitySnapshot))?.brain
      assert(root)
      for (const id of antigravityOwnedIds) {
        const dir = await conversation(root.realPath, id, start)
        for (const file of dir ? await containedAvatarImagesIn(dir.realPath, start) : []) {
          const image = await readIsolatedAvatar(file).catch(() => null)
          if (image) {
            assert.deepEqual((await roots(antigravitySnapshot))?.brain, root)
            assert.deepEqual(await conversation(root.realPath, id, start), dir)
            return image
          }
        }
      }
      return null
    }
    return antigravitySnapshot
      ? readOwnedAntigravityAvatarImage(antigravitySnapshot, antigravityOwnedIds)
      : null
  }
  const directory = codexImagesDir(stdout, env)
  const candidates = directory ? await containedAvatarImagesInDirectory(directory) : []
  for (const candidate of candidates) {
    const image = await readContainedAvatarImage(candidate).catch(() => null)
    if (image) {
      return image
    }
  }
  return null
}

/** Runs the agent once in an empty temp folder; `signal` stops it and its process tree. */
export async function runAvatarImageAgent(input: {
  agent: AvatarImageAgent
  prompt: string
  env: NodeJS.ProcessEnv | undefined
  signal: AbortSignal
}): Promise<AvatarRunOutcome> {
  const { agent, prompt, env, signal } = input
  if (signal.aborted) {
    return { ok: false, error: 'canceled' }
  }
  const cwd = await mkdtemp(join(tmpdir(), 'orca-avatar-'))
  let run, runId, managed
  let cleanup: string[] = []
  let antigravitySnapshot: AntigravityPreRunSnapshot | null = null
  let antigravityOwnedIds: string[] = []
  try {
    if (agent === 'grok') {
      // A file keeps the prompt out of argv: no Windows shim quoting, nothing in `ps`.
      await writeFile(join(cwd, PROMPT_FILE), prompt, 'utf-8')
    }
    const args = agentArgs(agent, cwd, prompt)
    if (agent === 'antigravity') {
      try {
        if (agyProfileRoutingEnabled()) {
          const resolved = await managedAgyHeadlessLaunch('agy', args, env, signal)
          const stage = await resolveAgyAvatarSource(systemAvatarInputs, resolved, env, signal)
          run = await agyDiscoveryFolder(getProfileUserDataPath())
          runId = await directoryId(run.path)
          managed = await stage(run.path, args, runId)
        }
      } catch (error) {
        if (!signal.aborted && error instanceof DamagedVault) {
          return { ok: false, error: 'account-unreadable' }
        }
        const failure = error instanceof VaultLockedError ? 'account-locked' : 'failed'
        return { ok: false, error: signal.aborted ? 'canceled' : failure }
      }
      antigravitySnapshot = await snapshotAntigravityPreRun(env, managed?.env.GEMINI_HOME)
      if (!antigravitySnapshot.ok || (managed && !(await managed.valid()))) {
        return { ok: false, error: 'failed' }
      }
    }
    const launch = { cwd, env: managed?.env ?? env, useCwdForNative: true }
    const binary =
      managed?.program ??
      (await findSourceControlAgentBinary({
        ...launch,
        binary: AGENT_BINARIES[agent],
        signal
      }).catch((error: unknown) => (signal.aborted ? null : Promise.reject(error))))
    // An abort before the spawn has no listener to hear it.
    if (signal.aborted) {
      return { ok: false, error: 'canceled' }
    }
    if (!binary) {
      return { ok: false, error: 'failed' }
    }
    const exit = await new Promise<AgentExit>((resolve) => {
      let child: ReturnType<typeof spawnSourceControlAgent>
      try {
        child = spawnSourceControlAgent({
          ...launch,
          binary,
          args: managed?.args ?? args,
          stdinMode: agent === 'codex' ? 'pipe' : 'ignore'
        })
      } catch (error) {
        console.error('[avatar-generation] Failed to start the image agent:', error)
        resolve({ kind: 'error', stdout: '' })
        return
      }
      let stdout = ''
      let stderr = ''
      let done = false
      const stop = (): Promise<void> =>
        killSourceControlAgentProcess(child).catch((error: unknown) => {
          console.error('[avatar-generation] Failed to stop the image agent:', error)
        })
      // Cleanup follows the stop, so a dying agent can't write into a folder being removed.
      const timer = setTimeout(() => {
        void stop().then(() => finish({ kind: 'timed-out', stdout }))
      }, AVATAR_RUN_TIMEOUT_MS)
      const onAbort = (): void => void stop()
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) {
        void stop()
      }
      function finish(value: AgentExit): void {
        if (done) {
          return
        }
        done = true
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      }
      // Decoded per stream, so a character split across chunks stays whole (paths can be non-ASCII).
      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        if (stdout.length < MAX_OUTPUT_CHARS) {
          stdout += chunk
        }
      })
      child.stderr?.on('data', (chunk: string) => {
        if (stderr.length < MAX_OUTPUT_CHARS) {
          stderr += chunk
        }
      })
      child.on('error', (error: Error) => {
        if (!('code' in error) || error.code !== 'ENOENT') {
          console.error('[avatar-generation] Image agent failed:', error)
        }
        finish({ kind: 'error', stdout })
      })
      child.on('close', (code: number | null) => finish({ kind: 'exit', code, stdout, stderr }))
      if (agent === 'codex') {
        child.stdin?.on?.('error', () => {})
        child.stdin?.end(prompt)
      }
    })
    // The run is one-off, even when canceled or timed out: its images and Grok session
    // must not pile up or show in session history.
    const grokSessionDirs = agent === 'grok' ? await grokRunSessionDirs(cwd, env) : []
    const codexDir = agent === 'codex' ? codexImagesDir(exit.stdout, env) : null
    if (agent === 'antigravity' && antigravitySnapshot) {
      antigravityOwnedIds = ownedAntigravityConversationIds(exit.stdout, antigravitySnapshot)
    }
    cleanup = agent === 'antigravity' ? [] : codexDir ? [codexDir] : grokSessionDirs
    if (signal.aborted) {
      return { ok: false, error: 'canceled' }
    }
    if (exit.kind === 'error' || (managed && !(await managed.valid()))) {
      return { ok: false, error: 'failed' }
    }
    if (exit.kind === 'timed-out') {
      return { ok: false, error: 'timed-out' }
    }
    const image = await readGeneratedImage(
      agent,
      exit.stdout,
      env,
      grokSessionDirs,
      antigravitySnapshot,
      antigravityOwnedIds
    ).catch(() => null)
    if (image && (!managed || (await managed.valid()))) {
      return { ok: true, image }
    }
    const failure = avatarRunFailure(agent, exit)
    if (exit.code !== 0) {
      return { ok: false, error: failure }
    }
    if (/\bREFUSED\b/.test(agentReplyText(exit.stdout))) {
      return { ok: false, error: 'no-image' }
    }
    return { ok: false, error: failure === 'failed' ? 'no-image' : failure }
  } finally {
    if (run && runId && (await directoryId(run.path).catch(() => null)) === runId) {
      await run.remove()
    } else if (!run && antigravitySnapshot && antigravityOwnedIds.length) {
      await cleanupOwnedAntigravityConversations(antigravitySnapshot, antigravityOwnedIds).catch(
        () => {}
      )
    }
    for (const directory of [cwd, ...cleanup]) {
      void removeTree(directory).catch(() => {})
    }
  }
}
