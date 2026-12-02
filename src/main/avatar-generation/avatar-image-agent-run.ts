// One short, separate agent run that makes a single avatar image, outside the user's chats.
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type {
  AvatarGenerationFailure,
  AvatarImageAgent,
  GeneratedAvatarImage
} from '../../shared/avatar-generation/avatar-generation-contract'
import {
  grokEncodedCwdDirName,
  resolveGrokSessionsDir
} from '../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { removeTree } from '../../shared/file-write/windows-transient-lock-removal'
import { spawnSourceControlAgent } from '../text-generation/execution/source-control-agent-launch'
import { killSourceControlAgentProcess } from '../text-generation/execution/source-control-agent-termination'
import {
  cleanupOwnedAntigravityConversations,
  ownedAntigravityConversationIds,
  resolveContainedAntigravityConversationDir,
  resolveVerifiedAntigravityRoots,
  snapshotAntigravityPreRun,
  type AntigravityPreRunSnapshot
} from './antigravity-avatar-conversation-containment'
import {
  isStrictDescendant,
  newestContainedAvatarImageIn,
  newestContainedAvatarImageInDirectory,
  readContainedAvatarImage,
  type ResolvedAvatarImage
} from './avatar-image-file-read'
import {
  agentErrorText,
  agentReplyText,
  classifyAvatarAgentFailure,
  codexThreadId,
  grokImagePaths
} from './avatar-image-agent-output'

const PROMPT_FILE = 'prompt.txt'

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

// agy makes images only through its built-in image-generator subagent, which saves under its own home.
const ANTIGRAVITY_IMAGE_STEER =
  'Use the image-generator subagent for this and wait for it to finish. Do not copy, move or save the image yourself.'

function agentArgs(agent: AvatarImageAgent, cwd: string, prompt: string): string[] {
  if (agent === 'codex') {
    // Read-only: the image tool saves under CODEX_HOME by itself; the run needs no shell or writes.
    // Low effort makes the same picture about a fifth faster than a high default.
    return [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--ephemeral',
      '-s',
      'read-only',
      '-c',
      'model_reasoning_effort="low"',
      '-C',
      cwd,
      '-'
    ]
  }
  if (agent === 'antigravity') {
    // Headless agy denies every tool that would ask for approval, so it can't run commands or write files.
    return [
      '-p',
      `${ANTIGRAVITY_IMAGE_STEER} ${prompt}`,
      '--output-format',
      'stream-json',
      '--print-timeout',
      '230s'
    ]
  }
  // The image tool is the only tool and the only one allowed; dontAsk refuses anything else,
  // and with Grok's default config it refuses the image tool too unless allowed by name.
  return [
    '--prompt-file',
    join(cwd, PROMPT_FILE),
    '--permission-mode',
    'dontAsk',
    '--tools',
    'image_gen',
    '--allow',
    'image_gen',
    '--disable-web-search',
    // Low effort makes the same picture about a fifth faster.
    '--reasoning-effort',
    'low',
    '--output-format',
    'streaming-json',
    '--cwd',
    cwd
  ]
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
  const sessions = resolveGrokSessionsDir(env ?? process.env)
  const roots = new Set([sessions, await realpath(sessions).catch(() => sessions)])
  const names = new Set([cwd, await realpath(cwd).catch(() => cwd)])
  return [...roots].flatMap((root) =>
    [...names].flatMap((path) => {
      const name = grokEncodedCwdDirName(path)
      return name ? [join(root, name)] : []
    })
  )
}

async function imagePath(
  agent: AvatarImageAgent,
  stdout: string,
  env: NodeJS.ProcessEnv | undefined,
  grokSessionDirs: string[],
  antigravitySnapshot: AntigravityPreRunSnapshot | null,
  antigravityOwnedIds: readonly string[]
): Promise<ResolvedAvatarImage | null> {
  if (agent === 'grok') {
    const path = grokImagePaths(stdout).at(-1)
    if (!path || !isAbsolute(path)) {
      return null
    }
    // Read only what this run saved in its own session folder, whatever a reply claims.
    const real = await realpath(path).catch(() => null)
    const matchedDir = real ? grokSessionDirs.find((dir) => isStrictDescendant(dir, real)) : null
    const realRoot = matchedDir ? await realpath(matchedDir).catch(() => null) : null
    return real && realRoot && isStrictDescendant(realRoot, real)
      ? { path: real, rootDir: realRoot }
      : null
  }
  if (agent === 'antigravity') {
    if (!antigravitySnapshot?.ok || antigravityOwnedIds.length === 0) {
      return null
    }
    const roots = await resolveVerifiedAntigravityRoots(antigravitySnapshot)
    if (!roots?.realBrain) {
      return null
    }
    // The main conversation holds the image; its subagents' folders are a fallback.
    for (const id of antigravityOwnedIds) {
      const convDir = await resolveContainedAntigravityConversationDir(
        roots.realBrain,
        id,
        antigravitySnapshot.startedAtMs
      )
      const found = convDir ? await newestContainedAvatarImageIn(convDir) : null
      if (found) {
        return found
      }
    }
    return null
  }
  const directory = codexImagesDir(stdout, env)
  return directory ? newestContainedAvatarImageInDirectory(directory) : null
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
  let cleanup: string[] = []
  let antigravitySnapshot: AntigravityPreRunSnapshot | null = null
  let antigravityOwnedIds: string[] = []
  try {
    if (agent === 'grok') {
      // A file keeps the prompt out of argv: no Windows shim quoting, nothing in `ps`.
      await writeFile(join(cwd, PROMPT_FILE), prompt, 'utf-8')
    }
    if (agent === 'antigravity') {
      // Snapshot pre-existing conversations before spawning agy so only newly created ones are owned.
      antigravitySnapshot = await snapshotAntigravityPreRun(env)
      if (!antigravitySnapshot.ok) {
        return { ok: false, error: 'failed' }
      }
    }
    // An abort while the folder or snapshot was made has no listener to hear it.
    if (signal.aborted) {
      return { ok: false, error: 'canceled' }
    }
    const exit = await new Promise<AgentExit>((resolve) => {
      let child: ReturnType<typeof spawnSourceControlAgent>
      try {
        child = spawnSourceControlAgent({
          binary: AGENT_BINARIES[agent],
          args: agentArgs(agent, cwd, prompt),
          cwd,
          env,
          stdinMode: agent === 'codex' ? 'pipe' : 'ignore',
          useCwdForNative: true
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
    if (exit.kind === 'error') {
      return { ok: false, error: 'failed' }
    }
    if (exit.kind === 'timed-out') {
      return { ok: false, error: 'timed-out' }
    }
    const resolved = await imagePath(
      agent,
      exit.stdout,
      env,
      grokSessionDirs,
      antigravitySnapshot,
      antigravityOwnedIds
    ).catch(() => null)
    const image = resolved ? await readContainedAvatarImage(resolved).catch(() => null) : null
    if (image) {
      return { ok: true, image }
    }
    const errorText = `${agentErrorText(exit.stdout)}\n${exit.stderr}`
    if (exit.code !== 0) {
      return { ok: false, error: classifyAvatarAgentFailure(errorText) }
    }
    if (/\bREFUSED\b/.test(agentReplyText(exit.stdout))) {
      return { ok: false, error: 'no-image' }
    }
    const failure = classifyAvatarAgentFailure(errorText)
    return { ok: false, error: failure === 'failed' ? 'no-image' : failure }
  } finally {
    if (agent === 'antigravity' && antigravitySnapshot && antigravityOwnedIds.length > 0) {
      await cleanupOwnedAntigravityConversations(antigravitySnapshot, antigravityOwnedIds).catch(
        () => {}
      )
    }
    for (const directory of [cwd, ...cleanup]) {
      void removeTree(directory).catch(() => {})
    }
  }
}
