import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, posix, win32 } from 'node:path'
import type { ProgramResumeCommand } from '#shared/program-resume/command'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata,
  type ResumableTuiAgent
} from '#shared/agent-session/lifecycle/agent-session-resume'

export type ProgramResumeSession = {
  agent: ResumableTuiAgent
  providerSession: AgentProviderSessionMetadata
}

type SessionLocator = { id: string; transcriptPath?: string }

/** The value of the first `--flag value` or `--flag=value` among `flags`. */
function flagValue(args: readonly string[], ...flags: string[]): string | undefined {
  for (const [index, arg] of args.entries()) {
    if (flags.includes(arg)) {
      return args[index + 1]
    }
    const flag = flags.find((name) => arg.startsWith(`${name}=`))
    if (flag) {
      return arg.slice(flag.length + 1)
    }
  }
  return undefined
}

/** Pi-family transcripts are `<timestamp>_<session id>.jsonl`. */
function transcriptLocator(path: string | undefined): SessionLocator | null {
  const id =
    path && isAbsolute(path) ? /[\\/][^_\\/]+_([^\\/]+)\.jsonl$/.exec(path)?.[1] : undefined
  return path && id ? { id, transcriptPath: path } : null
}

/** Pi reports a bare id, but Orca resumes it by transcript, as its extension reports it. */
async function piLocator(
  args: readonly string[],
  cwd: string | undefined
): Promise<SessionLocator | null> {
  const session = flagValue(args, '--session')
  if (!session || isAbsolute(session)) {
    return transcriptLocator(session)
  }
  const agentDir = flagValue(args, '--agent-dir') ?? join(homedir(), '.pi', 'agent')
  const cwdFolder = cwd && `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`
  const folder =
    flagValue(args, '--session-dir') ?? (cwdFolder && join(agentDir, 'sessions', cwdFolder))
  if (!folder || !isAbsolute(folder)) {
    return null
  }
  const files = await readdir(folder).catch((): string[] => [])
  const file = files.find((name) => name.endsWith(`_${session}.jsonl`))
  return file ? { id: session, transcriptPath: join(folder, file) } : null
}

function idLocator(id: string | undefined): SessionLocator | null {
  return id ? { id } : null
}

const READERS: Record<
  string,
  {
    agent: ResumableTuiAgent
    locate: (
      args: readonly string[],
      cwd: string | undefined
    ) => SessionLocator | null | Promise<SessionLocator | null>
  }
> = {
  copilot: { agent: 'copilot', locate: (args) => idLocator(flagValue(args, '--resume')) },
  kimi: { agent: 'kimi', locate: (args) => idLocator(flagValue(args, '-r', '--session')) },
  omp: { agent: 'omp', locate: (args) => transcriptLocator(flagValue(args, '--restore')) },
  pi: { agent: 'pi', locate: piLocator }
}

function commandName(program: string): string {
  const name = process.platform === 'win32' ? win32.basename(program) : posix.basename(program)
  return name.replace(/\.(?:exe|cmd|bat|ps1)$/i, '')
}

/** Reads only the conversation a known agent named, if any; Orca resumes it with its own command. */
export async function readProgramResumeSession(
  command: ProgramResumeCommand
): Promise<ProgramResumeSession | null> {
  const [program, ...args] = command.argv
  const name = commandName(program)
  const reader = Object.hasOwn(READERS, name) ? READERS[name] : undefined
  const locator = await reader?.locate(args, command.cwd)
  const providerSession =
    locator && normalizeAgentProviderSession({ key: 'session_id', ...locator, cwd: command.cwd })
  return reader && providerSession ? { agent: reader.agent, providerSession } : null
}
