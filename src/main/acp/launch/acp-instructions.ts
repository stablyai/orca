// ACP has no standard channel for standing instructions; each agent takes them its own way.

import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { nativeChatScratchFolderName } from '../../native-chat/conversation-files/native-chat-scratch-folder'
import { nativeChatVisualsScratchNote } from '../../native-chat/conversation-files/native-chat-visuals-delivery'
import { withOpenCodeInstructionsFile } from '../../opencode/opencode-inline-config'
import type { AcpLaunchSpec } from './acp-launch-contract'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import { acpAgentName } from '../session/acp-structured-agent-definitions'
import { placeCursorOpeningRule } from '../../cursor/cursor-opening-rule'
import { removeFolderContextFile, writeFolderContextFile } from './acp-folder-context-file'
import { clearEarlierRunsOnce } from './acp-instructions-earlier-runs'
import {
  openCodeSourceConfigDirectory,
  openCodeTakesConfigDirInstructions,
  writeOpenCodeInstructionsConfigDir
} from '../../opencode/opencode-instructions-config-dir'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

/** What a launch adds so the agent's own system prompt carries the instructions. */
export type AcpInstructionsLaunch = {
  /** After the agent's own arguments. */
  args?: string[]
  env?: Record<string, string>
  /** `_meta` on `session/new`. */
  sessionMeta?: Record<string, unknown>
  /** Resume-only `_meta` for shared servers (e.g. per-chat visuals scratch path). */
  resumeSessionMeta?: Record<string, unknown>
  /** Whether the agent's `initialize` says it takes `sessionMeta`; a session it doesn't never opens. */
  takesSessionMeta?: (initialized: InitializeResponse) => boolean
  /** An agent that doesn't take `sessionMeta` starts without it instead of refusing to start. */
  sessionMetaOptional?: true
  /** Runs around every `session/new` and `session/load` in the session's folder; returns what undoes it. */
  aroundSessionOpen?: (cwd: string) => Promise<() => Promise<void>>
  /** Removes what this launch wrote once its child has exited or the launch is abandoned. */
  release?: () => Promise<void>
}

/** Opens a session with what `aroundSessionOpen` places there for the open. A failed undo never
 *  fails the open: an accepted reopen must not be replaced by a new session over it. */
export async function withAcpSessionOpen<T>(
  launch: Pick<AcpInstructionsLaunch, 'aroundSessionOpen'>,
  cwd: string,
  open: () => Promise<T>
): Promise<T> {
  const undo = await launch.aroundSessionOpen?.(cwd)
  try {
    return await open()
  } finally {
    await undo?.().catch((error: unknown) => {
      console.warn('[acp] removing what a session open placed failed', error)
    })
  }
}

export type AcpInstructionsDelivery = {
  /** Every start of the agent gives it the current text, a reopened conversation included;
   *  otherwise a reopened one keeps the text it began with. */
  eachStart: boolean
  launch: AcpInstructionsLaunchInput
  /** Optional resume-only session `_meta` delivering a shared server's per-chat visuals scratch path. */
  resumeVisualsMeta?: (scratchFolder: string) => Record<string, unknown>
}

type AcpInstructionsLaunchInput = (input: {
  text: string
  /** Writes the text to a file only this host's user can read, and returns its path. */
  file: () => Promise<string>
  /** Writes `content` at `path` inside a folder of this chat's own that only this host's user can
   *  read, and returns the folder. */
  folder: (path: string, content: string) => Promise<string>
  /** Makes a new, empty folder only this host's user can read, for this launch, and returns its path. */
  emptyFolder: () => Promise<string>
  /** What the child will see, inherited values included. */
  env: Readonly<Record<string, string>>
  /** The folder the agent runs in, on this host. */
  cwd: string
  /** The launched program's version; null when its check could not tell. */
  version: string | null
}) => Promise<AcpInstructionsLaunch | null>

const givenEachStart = (launch: AcpInstructionsLaunchInput): AcpInstructionsDelivery => ({
  eachStart: true,
  launch
})

const keptWithSession = (launch: AcpInstructionsLaunchInput): AcpInstructionsDelivery => ({
  eachStart: false,
  launch
})

// Grok keeps them with the session, so a reopened conversation keeps the preamble it began with,
// in a new process too (checked live on 1.0.92).
export const deliverGrokInstructions = keptWithSession(async ({ text }) => ({
  sessionMeta: { rules: text }
}))

const AntigravitySystemPromptCapability = lazyZodSchema(() =>
  z.object({
    antigravity: z.object({ systemPrompt: z.object({ append: z.literal(true) }) })
  })
)

/** Whether the Antigravity server appends `_meta.antigravity.systemPrompt.append` to its system prompt. */
export function antigravityTakesSystemPrompt(initialized: InitializeResponse): boolean {
  return AntigravitySystemPromptCapability.safeParse(initialized.agentCapabilities?._meta).success
}

// agy keeps them with the session, so a reopened conversation keeps the preamble it began with,
// in a new process too (checked live on 1.5.20).
export const deliverAntigravityInstructions: AcpInstructionsDelivery = {
  ...keptWithSession(async ({ text, cwd }) => {
    // agy also reads the folder's GEMINI.md, where a bot that ran on Gemini CLI before moving to
    // Antigravity left Orca's copy of these instructions.
    await removeFolderContextFile(cwd, 'GEMINI.md', 'Gemini').catch(() => undefined)
    return {
      sessionMeta: { antigravity: { systemPrompt: { append: text } } },
      takesSessionMeta: antigravityTakesSystemPrompt
    }
  }),
  resumeVisualsMeta: (folder) => ({
    antigravity: { systemPrompt: { append: nativeChatVisualsScratchNote(folder) } }
  })
}

/** OpenCode 1.x and its forks: appended to the user's own inline instructions in `variable`, never
 *  replacing them. */
function inlineConfigInstructions(variable: string): AcpInstructionsLaunchInput {
  return async ({ env, file }) => {
    const content = withOpenCodeInstructionsFile(env[variable], await file())
    return content === null ? null : { env: { [variable]: content } }
  }
}

const deliverOpenCode1Instructions = inlineConfigInstructions('OPENCODE_CONFIG_CONTENT')
// Each launch passes them in its environment, and they build every request's system prompt.
export const deliverKiloInstructions = givenEachStart(
  inlineConfigInstructions('KILO_CONFIG_CONTENT')
)
export const deliverMimoInstructions = givenEachStart(
  inlineConfigInstructions('MIMOCODE_CONFIG_CONTENT')
)

/** 1.x: as its forks. 2.x ignores inline instructions, so they follow the user's own global
 *  AGENTS.md in a config folder that links the rest of theirs. */
export const deliverOpenCodeInstructions = givenEachStart(
  async (input): Promise<AcpInstructionsLaunch | null> => {
    const { text, emptyFolder, env, version } = input
    if (openCodeTakesConfigDirInstructions(version)) {
      const configDir = await emptyFolder()
      const release = () => removeTreeKeepingLinkTargets(configDir)
      await writeOpenCodeInstructionsConfigDir(
        configDir,
        openCodeSourceConfigDirectory(env),
        text
      ).catch(async (error: unknown) => {
        await release()
        throw error
      })
      return { env: { OPENCODE_CONFIG_DIR: configDir }, release }
    }
    return deliverOpenCode1Instructions(input)
  }
)

// OMP and Auggie, both built on Pi, read the file; a path keeps the text out of the process list
// and clear of argument-length limits.
export const deliverAppendSystemPromptInstructions = givenEachStart(async ({ file }) => ({
  args: [`--append-system-prompt=${await file()}`]
}))

// Kiro keeps steering sent on `session/new` with the session, so a reopen keeps the preamble it began with.
export const deliverKiroInstructions = keptWithSession(async ({ text }) => ({
  sessionMeta: { kiro: { steering: [{ name: 'orca', inclusion: 'always', content: text }] } }
}))

// Rebuilds its system prompt at every start from the file each launch passes via `--append-system-prompt-file`.
export const deliverAppendSystemPromptFileInstructions = givenEachStart(async ({ file }) => ({
  args: ['--append-system-prompt-file', await file()]
}))

export const deliverDroidInstructions = deliverAppendSystemPromptFileInstructions

// Cursor reads its folder's rules once per process, at its first open, and keeps none with the
// session, so every open places them.
export const deliverCursorInstructions = givenEachStart(async ({ text }) => ({
  aroundSessionOpen: (cwd) => placeCursorOpeningRule(cwd, text)
}))

// Hermes builds its system prompt from the folder's `.hermes.md` at the first turn and again at
// each compaction, so the file stays; every launch rewrites it with the current text. Only Hermes
// reads it, ahead of AGENTS.md.
export const deliverHermesInstructions = keptWithSession(async ({ text, cwd }) => {
  await writeFolderContextFile(cwd, '.hermes.md', 'Hermes', text)
  return {}
})

// Kimi builds its system prompt from the folder's AGENTS.md files at `session/new` and keeps it
// across reopens and compactions. Only Kimi reads `.kimi-code/AGENTS.md`; it stays, because a
// running Kimi treats a removed one as stale and stops following it.
export const deliverKimiInstructions = keptWithSession(async ({ text, cwd }) => {
  await writeFolderContextFile(cwd, join('.kimi-code', 'AGENTS.md'), 'Kimi', text)
  return {}
})

// Goose takes no system prompt over ACP and rebuilds its own from the folder's `.goosehints` before
// every model call, so a reopened chat reads what its latest launch wrote (checked live on 1.60.2).
export const deliverGooseInstructions = givenEachStart(async ({ text, cwd }) => {
  await writeFolderContextFile(cwd, '.goosehints', 'Goose', text)
  return {}
})

// Gemini ignores `_meta` and builds its context from the folder's GEMINI.md at every start, a
// reopen and each compression included, but reads it only in a trusted folder, so the launch trusts it.
export const deliverGeminiInstructions = givenEachStart(async ({ text, cwd }) => {
  await writeFolderContextFile(cwd, 'GEMINI.md', 'Gemini', text)
  return { env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' } }
})

// Qwen rebuilds its system prompt from the folder's QWEN.md at every start, reopens included
// (checked live on 0.28.0), so every launch rewrites it with the current text.
export const deliverQwenCodeInstructions = givenEachStart(async ({ text, cwd }) => {
  await writeFolderContextFile(cwd, 'QWEN.md', 'Qwen Code', text)
  return {}
})

// Cline rebuilds its system prompt from the folder's rules at every start, reopens included
// (checked live on 3.0.75); `.cline/rules` sits beside the user's own `.clinerules`.
export const deliverClineInstructions = givenEachStart(async ({ text, cwd }) => {
  await writeFolderContextFile(cwd, join('.cline', 'rules', 'orca.md'), 'Cline', text)
  return {}
})

// Devin reads the folder's AGENTS.local.md as an always-on rule at `session/new` and keeps it with
// the session, so a reopened chat keeps the text it began with (checked live on 3000.14.30821).
export const deliverDevinInstructions = keptWithSession(async ({ text, cwd }) => {
  await writeFolderContextFile(cwd, 'AGENTS.local.md', 'Devin', text)
  return {}
})

// CodeBuddy rebuilds its system prompt from the folder's CODEBUDDY.local.md at every start, reopens
// included (checked live on 2.185.0). Its --append-system-prompt takes only inline text, which a
// grown bot preamble would push past Windows' command-line limit.
export const deliverCodeBuddyInstructions = givenEachStart(async ({ text, cwd }) => {
  await writeFolderContextFile(cwd, 'CODEBUDDY.local.md', 'CodeBuddy', text)
  return {}
})

// Copilot rebuilds them at every start from its instruction sources, so each launch passes the folder.
// Only an instructions file applies at once: an AGENTS.md there counts as nested and loads on demand.
export const deliverCopilotInstructions = givenEachStart(async ({ text, folder, env }) => {
  const dir = await folder(
    join('.github', 'instructions', 'orca.instructions.md'),
    `---\napplyTo: "**"\n---\n${text}\n`
  )
  // The list is comma-separated, so a folder with a comma in its path would silently go unread.
  if (dir.includes(',')) {
    return null
  }
  const inherited = env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS?.trim()
  return { env: { COPILOT_CUSTOM_INSTRUCTIONS_DIRS: inherited ? `${inherited},${dir}` : dir } }
})

// DSH mounts standing instructions via a per-launch Cordis `--patch` plugin without modifying
// workspace files; `interpolate: false` keeps `{{...}}` text literal (checked live on 0.2.2-rc.5).
export const deliverDshInstructions = givenEachStart(async ({ text, emptyFolder }) => {
  const dir = await emptyFolder()
  const release = () => rm(dir, { recursive: true, force: true }).catch(() => undefined)
  try {
    const pluginPath = join(dir, 'orca-instructions.mjs')
    const patchPath = join(dir, 'orca-instructions.patch.json')
    const plugin = `export const inject = ['systemPrompt']\nexport function apply(ctx) {\n  ctx.systemPrompt.section({ name: 'orca-instructions', order: 900, text: ${JSON.stringify(text)}, interpolate: false })\n}\n`
    const patch = JSON.stringify([{ insert: [{ id: 'orca-instructions', name: pluginPath }] }])
    await writeFile(pluginPath, plugin, { mode: 0o600 })
    await writeFile(patchPath, patch, { mode: 0o600 })
    return { args: ['--patch', patchPath], release }
  } catch (error: unknown) {
    await release()
    throw error
  }
})

// ZenAgent takes extra system text from a Python extension module, which keeps the text out of the
// process list and needs no new CLI surface; `--extension` reaches every frontend.
export const deliverZenInstructions = givenEachStart(async ({ text, emptyFolder }) => {
  const dir = await emptyFolder()
  const release = () => rm(dir, { recursive: true, force: true }).catch(() => undefined)
  try {
    const modulePath = join(dir, 'orca-instructions.py')
    const source = `def register(api):\n    api.add_system_prompt(${JSON.stringify(text)}, section="orca-instructions")\n`
    await writeFile(modulePath, source, { mode: 0o600 })
    return { args: ['--extension', modulePath], release }
  } catch (error: unknown) {
    await release()
    throw error
  }
})

async function instructionsRoot(dataDirectory: string, sessionId: string): Promise<string> {
  const root = join(dataDirectory, 'acp-instructions')
  await clearEarlierRunsOnce(root, sessionId, (path) => rm(path, { recursive: true, force: true }))
  await mkdir(root, { recursive: true, mode: 0o700 })
  return root
}

// Replaced whole, so a running child of the same chat never reads a half-written file.
async function replaceFile(path: string, content: string): Promise<void> {
  const staged = `${path}.${randomUUID()}`
  await writeFile(staged, content, { mode: 0o600 })
  await rename(staged, path)
}

/** One file per chat, rewritten at each launch. */
export async function writeAcpInstructionsFile(
  dataDirectory: string,
  sessionId: string,
  text: string
): Promise<string> {
  const path = join(
    await instructionsRoot(dataDirectory, sessionId),
    `${nativeChatScratchFolderName(sessionId)}.md`
  )
  await replaceFile(path, text)
  return path
}

/** One folder per chat, its file rewritten at each launch; returns the folder. */
export async function writeAcpInstructionsFolder(
  dataDirectory: string,
  sessionId: string,
  path: string,
  content: string
): Promise<string> {
  const dir = join(
    await instructionsRoot(dataDirectory, sessionId),
    nativeChatScratchFolderName(sessionId)
  )
  const target = join(dir, path)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  await replaceFile(target, content)
  return dir
}

/** Removes a tree, unlinking links and junctions rather than descending into them (#1083). */
async function removeTreeKeepingLinkTargets(path: string): Promise<void> {
  const stats = await lstat(path).catch(() => null)
  if (!stats) {
    return
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    await unlink(path).catch(() => undefined)
    return
  }
  for (const name of await readdir(path).catch(() => [])) {
    await removeTreeKeepingLinkTargets(join(path, name))
  }
  await rmdir(path).catch(() => undefined)
}

/** A new folder per launch, so a child still running from an earlier one keeps reading its own.
 *  Folders may link into the user's files, so clearing never follows a link (#1083). */
export async function makeAcpInstructionsFolder(
  dataDirectory: string,
  sessionId: string
): Promise<string> {
  const root = join(dataDirectory, 'acp-instructions-folders')
  const name = `${nativeChatScratchFolderName(sessionId)}-${randomUUID()}`
  await clearEarlierRunsOnce(root, sessionId, removeTreeKeepingLinkTargets, name)
  const path = join(root, name)
  await mkdir(path, { recursive: true, mode: 0o700 })
  return path
}

/** Null for a session without instructions; throws when the agent cannot take them, so the session
 *  never starts without them. */
export async function acpLaunchInstructions(
  spec: Pick<AcpLaunchSpec, 'agent' | 'instructions'>,
  dataDirectory: string,
  input: {
    sessionId: string
    text: string | null
    env: Readonly<Record<string, string>>
    cwd: string
    version?: string | null
  }
): Promise<AcpInstructionsLaunch | null> {
  const { text } = input
  if (!text) {
    return null
  }
  const delivered = await spec.instructions?.launch({
    text,
    env: input.env,
    cwd: input.cwd,
    file: () => writeAcpInstructionsFile(dataDirectory, input.sessionId, text),
    folder: (path, content) =>
      writeAcpInstructionsFolder(dataDirectory, input.sessionId, path, content),
    emptyFolder: () => makeAcpInstructionsFolder(dataDirectory, input.sessionId),
    version: input.version ?? null
  })
  if (!delivered) {
    throw new Error(
      `${acpAgentName(spec.agent)} cannot take this chat's standing instructions, so it did not start`
    )
  }
  return delivered
}
