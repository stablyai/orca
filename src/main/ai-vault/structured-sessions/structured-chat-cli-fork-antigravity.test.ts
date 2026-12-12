import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentForksConversations,
  agentForksThroughChat
} from '../../../shared/agent-launch/startup/agent-resume-argv'
import { isAgentSessionRefusalError } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { antigravityTranscriptReferencePrompt } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { buildAntigravityReferenceStartup } from '../../../shared/ai-vault/resume/ai-vault-antigravity-reference-startup'
import { buildAiVaultForkStartup } from '../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { createGlobalSettingsFixture } from '../../../shared/settings/global-settings-test-fixture'
import { antigravitySessionSlotDir } from '../../antigravity/antigravity-session-store'
import {
  ANTIGRAVITY_TRANSCRIPT_IMPORT,
  resolveAntigravityChatConversationStores
} from '../../antigravity/antigravity-transcript-import'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { prepareAiVaultSessionResume } from '../../ipc/ai-vault/ai-vault-resume'
import type { AgentSessionConversationKeys } from '../../runtime/agent-session/records/agent-session-conversation-key-index'
import { buildMobileTerminalChatFork } from '../../runtime/terminal/launch/mobile-terminal-chat-fork'
import {
  assertStructuredChatCliForkRuntimeCompatible,
  prepareStructuredChatCliFork
} from './structured-chat-cli-fork'
import { assertLegacyAiVaultResumeCommandAllowed } from './structured-session-ownership'

const tempDirs: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  setStructuredAgentSessionHost(null)
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-agy-cli-fork-'))
  tempDirs.push(root)
  return root
}

function installAntigravityChat(args: {
  sessionId: string
  workspaceId: string
  workspaceDir: string
  conversationId: string
  accountHome: AgentSessionAccountHome
  launchedAccountHome?: AgentSessionAccountHome
  launchEnv?: NodeJS.ProcessEnv
}): void {
  const lease = agentSessionLeaseFixture({ sessionId: args.sessionId })
  const fixture = agentSessionRecordFixture(lease)
  const record = {
    ...fixture,
    sessionId: args.sessionId,
    provider: 'antigravity',
    accountHome: args.accountHome,
    ...(args.launchedAccountHome
      ? { launchedAccount: { fence: 1, accountHome: args.launchedAccountHome } }
      : {}),
    location: {
      ...fixture.location,
      workspaceId: args.workspaceId,
      executionHostId: 'local' as const,
      wslDistro: null
    },
    providerHandleChain: [
      {
        ...fixture.providerHandleChain[0]!,
        handle: { transport: 'acp', agent: 'antigravity' as const, nativeId: args.conversationId }
      }
    ],
    lease
  }
  const view = agentSessionConversationView(record)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fork preparation and ownership checks read only store records/views, resolveWorkspacePath, resolveLaunchEnv, and savedContent.
  setStructuredAgentSessionHost({
    savedContent: async () => 'content' as const,
    deps: {
      resolveWorkspacePath: async () => args.workspaceDir,
      resolveLaunchEnv: async () => args.launchEnv ?? {},
      store: {
        hostId: 'local',
        getRecord: (id: string) => (id === record.sessionId ? record : null),
        selectWritableRecord: (id: string) =>
          id === record.sessionId ? { kind: 'writable', record } : { kind: 'missing' },
        requireWritableRecord: () => record,
        listConversations: () => [view],
        conversationsKeyedBy: (keys: AgentSessionConversationKeys, key: string) =>
          keys(view).includes(key) ? [view] : []
      }
    }
  } as never)
}

function simulateCmdLineForCreateProcess(line: string, env: Record<string, string> = {}): string {
  const expanded = line.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (full, name: string) =>
    name in env ? env[name]! : full
  )
  let inQuote = false
  let out = ''
  for (let i = 0; i < expanded.length; i += 1) {
    const ch = expanded[i]!
    if (!inQuote && ch === '^' && i + 1 < expanded.length) {
      out += expanded[++i]!
    } else if (ch === '"') {
      inQuote = !inQuote
      out += ch
    } else if (!inQuote && /[&|<>()]/.test(ch)) {
      throw new Error(`Unescaped cmd operator ${ch}`)
    } else {
      out += ch
    }
  }
  if (inQuote) {
    throw new Error('Odd cmd quote parity')
  }
  return out
}

function parseCommandLineToArgvW(cmd: string): string[] {
  const args: string[] = []
  let rest = cmd
  while ((rest = rest.replace(/^[ \t]+/, '')).length > 0) {
    let arg = ''
    let inQuote = false
    let slashes = 0
    let i = 0
    for (; i < rest.length; i += 1) {
      const ch = rest[i]!
      if ((ch === ' ' || ch === '\t') && !inQuote) {
        arg += '\\'.repeat(slashes)
        slashes = 0
        i += 1
        break
      }
      if (ch === '\\') {
        slashes += 1
      } else if (ch === '"') {
        arg += '\\'.repeat(Math.floor(slashes / 2))
        if (slashes % 2 === 0) {
          if (inQuote && rest[i + 1] === '"') {
            arg += '"'
            i += 1
          }
          inQuote = !inQuote
        } else {
          arg += '"'
        }
        slashes = 0
      } else {
        arg += `${'\\'.repeat(slashes)}${ch}`
        slashes = 0
      }
    }
    args.push(arg + '\\'.repeat(slashes))
    rest = rest.slice(i)
  }
  return args
}

describe('Antigravity structured chat CLI fork', () => {
  it('resolves open chat transcripts across host .gemini, Windows USERPROFILE/HOMEDRIVE, and Orca homes while blocking traversal and keeping CLI import .gemini-only', async () => {
    expect(agentForksConversations('antigravity')).toBe(true)
    expect(agentForksThroughChat('antigravity')).toBe(false)

    const root = await makeTempRoot()
    const workspaceDir = join(root, 'workspace')
    const hostHome = join(root, 'host-user')
    const msysHome = join(root, 'msys-home')
    const orcaHome = join(root, 'antigravity-agy-chat')
    const legacyHome = join(root, 'antigravity-chat')
    const hostLogs = join(
      hostHome,
      '.gemini',
      'antigravity-cli',
      'brain',
      'conv-host',
      '.system_generated',
      'logs'
    )
    const orcaLogs = join(
      orcaHome,
      'antigravity-acp',
      'brain',
      'conv-orca',
      '.system_generated',
      'logs'
    )
    const legacyLogs = join(
      legacyHome,
      'antigravity-acp',
      'brain',
      'conv-legacy',
      '.system_generated',
      'logs'
    )
    await Promise.all(
      [workspaceDir, hostLogs, orcaLogs, legacyLogs].map((dir) => mkdir(dir, { recursive: true }))
    )
    await writeFile(join(hostLogs, 'transcript.jsonl'), '{"step":1}\n')
    await writeFile(join(hostLogs, 'transcript_full.jsonl'), '{"step":1,"full":true}\n')
    await writeFile(join(orcaLogs, 'transcript.jsonl'), '{"step":1}\n')
    await writeFile(join(legacyLogs, 'transcript.jsonl'), '{"step":1}\n')

    installAntigravityChat({
      sessionId: 'chat-host',
      workspaceId: 'ws-1',
      workspaceDir,
      conversationId: 'conv-host',
      accountHome: { variable: 'GEMINI_HOME', path: join(msysHome, '.gemini') },
      launchEnv: { HOME: msysHome, USERPROFILE: hostHome }
    })
    const hostPrepared = await prepareStructuredChatCliFork(
      { sourceChat: { sessionId: 'chat-host', workspaceId: 'ws-1' }, fork: true },
      async () => ({ useRealCodexHome: false })
    )
    expect(hostPrepared.cliForkSource?.filePath).toBe(join(hostLogs, 'transcript_full.jsonl'))

    const winStores = resolveAntigravityChatConversationStores(
      { variable: 'GEMINI_HOME', path: 'C:\\msys64\\home\\ada\\.gemini' },
      { HOMEDRIVE: 'D:', HOMEPATH: '\\Users\\ada', HOME: 'C:\\msys64\\home\\ada' },
      'win32'
    )
    expect(winStores.slice(0, 2)).toEqual([
      'C:\\msys64\\home\\ada\\.gemini\\antigravity-cli',
      'D:\\Users\\ada\\.gemini\\antigravity-cli'
    ])
    const linuxStores = resolveAntigravityChatConversationStores(
      { variable: 'GEMINI_HOME', path: '/opt/msys/ada/.gemini' },
      { HOME: '/home/ada', HOMEDRIVE: '/mnt/d', HOMEPATH: '/win-users/ada' },
      'linux'
    )
    expect(linuxStores.slice(0, 3)).toEqual([
      '/opt/msys/ada/.gemini/antigravity-cli',
      '/home/ada/.gemini/antigravity-cli',
      '/mnt/d/win-users/ada/.gemini/antigravity-cli'
    ])
    const crossDriveWinSlotStores = resolveAntigravityChatConversationStores(
      { variable: 'GEMINI_HOME', path: 'D:\\Users\\ada\\.gemini' },
      { USERPROFILE: 'D:\\Users\\ada' },
      'win32',
      { sessionId: 'chat-slot', dataDirectory: 'C:\\Users\\ada\\AppData\\Roaming\\orca' }
    )
    expect(crossDriveWinSlotStores[0]).toMatch(
      /^C:\\Users\\ada\\AppData\\Roaming\\orca\\agy-sessions\\/
    )
    expect(crossDriveWinSlotStores[1]).toMatch(/^D:\\Users\\ada\\.gemini\\sessions\\/)
    expect(crossDriveWinSlotStores[2]).toBe('D:\\Users\\ada\\.gemini\\antigravity-cli')

    const dataDirectory = join(root, 'orca-data')
    const slotDir = antigravitySessionSlotDir(dataDirectory, 'chat-slot')
    const slotLogs = join(slotDir, 'brain', 'conv-host', '.system_generated', 'logs')
    await mkdir(join(slotDir, 'conversations'), { recursive: true })
    await mkdir(slotLogs, { recursive: true })
    await writeFile(join(slotLogs, 'transcript_full.jsonl'), '{"step":2,"slot":true}\n')
    installAntigravityChat({
      sessionId: 'chat-slot',
      workspaceId: 'ws-1',
      workspaceDir,
      conversationId: 'conv-host',
      accountHome: { variable: 'GEMINI_HOME', path: join(hostHome, '.gemini') },
      launchEnv: { HOME: hostHome, USERPROFILE: hostHome }
    })
    const slotPrepared = await prepareStructuredChatCliFork(
      { sourceChat: { sessionId: 'chat-slot', workspaceId: 'ws-1' }, fork: true },
      async () => ({ useRealCodexHome: false }),
      { dataDirectory }
    )
    expect(slotPrepared.cliForkSource?.filePath).toBe(join(slotLogs, 'transcript_full.jsonl'))
    const ipcSlotPrepared = await prepareAiVaultSessionResume(
      { sourceChat: { sessionId: 'chat-slot', workspaceId: 'ws-1' }, fork: true },
      { getUserDataPath: () => dataDirectory }
    )
    expect(ipcSlotPrepared.cliForkSource?.filePath).toBe(join(slotLogs, 'transcript_full.jsonl'))
    await expect(
      prepareAiVaultSessionResume(
        { sourceChat: { sessionId: 'chat-slot', workspaceId: 'ws-1' }, fork: true },
        {
          getUserDataPath: () => dataDirectory,
          resolveChatForkTerminalLaunchRuntime: () => ({
            platform: process.platform,
            pty: { shellOverride: 'wsl.exe', terminalWindowsWslDistro: 'Ubuntu' },
            workspacePath: workspaceDir
          })
        }
      )
    ).rejects.toThrow('This session cannot be opened in the CLI.')

    await writeFile(join(slotDir, 'conversations', 'conv-host.db.migrating'), '1')
    const migratingFallback = await prepareStructuredChatCliFork(
      { sourceChat: { sessionId: 'chat-slot', workspaceId: 'ws-1' }, fork: true },
      async () => ({ useRealCodexHome: false }),
      { dataDirectory }
    )
    expect(migratingFallback.cliForkSource?.filePath).toBe(join(hostLogs, 'transcript_full.jsonl'))

    installAntigravityChat({
      sessionId: 'chat-moved',
      workspaceId: 'ws-1',
      workspaceDir,
      conversationId: 'conv-orca',
      accountHome: { variable: 'GEMINI_HOME', path: join(hostHome, '.gemini') },
      launchedAccountHome: { variable: 'GEMINI_HOME', path: orcaHome }
    })
    const movedPrepared = await prepareStructuredChatCliFork(
      { sourceChat: { sessionId: 'chat-moved', workspaceId: 'ws-1' }, fork: true },
      async () => ({ useRealCodexHome: false })
    )
    expect(movedPrepared.cliForkSource?.filePath).toBe(join(orcaLogs, 'transcript.jsonl'))

    installAntigravityChat({
      sessionId: 'chat-legacy',
      workspaceId: 'ws-1',
      workspaceDir,
      conversationId: 'conv-legacy',
      accountHome: { variable: 'GEMINI_HOME', path: legacyHome }
    })
    const legacyPrepared = await prepareStructuredChatCliFork(
      { sourceChat: { sessionId: 'chat-legacy', workspaceId: 'ws-1' }, fork: true },
      async () => ({ useRealCodexHome: false })
    )
    expect(legacyPrepared.cliForkSource?.filePath).toBe(join(legacyLogs, 'transcript.jsonl'))

    const siblingTraversalLogs = join(
      orcaHome,
      'antigravity-acp',
      'conv-orca',
      '.system_generated',
      'logs'
    )
    await mkdir(siblingTraversalLogs, { recursive: true })
    await writeFile(
      join(siblingTraversalLogs, 'transcript_full.jsonl'),
      '{"step":1,"sibling":true}\n'
    )
    installAntigravityChat({
      sessionId: 'chat-traversal',
      workspaceId: 'ws-1',
      workspaceDir,
      conversationId: '../conv-orca',
      accountHome: { variable: 'GEMINI_HOME', path: orcaHome }
    })
    await expect(
      prepareStructuredChatCliFork(
        { sourceChat: { sessionId: 'chat-traversal', workspaceId: 'ws-1' }, fork: true },
        async () => ({ useRealCodexHome: false })
      )
    ).rejects.toThrow('This chat has no saved conversation to copy.')

    expect(
      ANTIGRAVITY_TRANSCRIPT_IMPORT.conversationStore({
        accountHome: { variable: 'GEMINI_HOME', path: orcaHome },
        launchEnv: { HOME: hostHome, USERPROFILE: hostHome }
      })
    ).toBeNull()
    try {
      const candidates = await ANTIGRAVITY_TRANSCRIPT_IMPORT.accountHomeCandidates({
        settings: {},
        selectedAccountHome: { variable: 'GEMINI_HOME', path: orcaHome }
      })
      expect(candidates).not.toContainEqual({ variable: 'GEMINI_HOME', path: orcaHome })
    } catch (error: unknown) {
      expect(
        isAgentSessionRefusalError(error) &&
          error.refusal.code === 'structured_agent_session_unsupported'
      ).toBe(true)
    }
  })

  it('quotes --add-dir and --prompt-interactive across posix, cmd.exe, and PowerShell Legacy/Windows/Standard modes while preserving ownership and runtime guards', async () => {
    const root = await makeTempRoot()
    const workspaceDir = join(root, 'workspace')
    await mkdir(workspaceDir, { recursive: true })
    installAntigravityChat({
      sessionId: 'chat-guard',
      workspaceId: 'ws-1',
      workspaceDir,
      conversationId: 'conv-guard',
      accountHome: { variable: 'GEMINI_HOME', path: join(root, 'antigravity-agy-chat') }
    })

    const posixFork = buildAiVaultForkStartup({
      session: {
        agent: 'antigravity',
        sessionId: 'conv-guard',
        filePath:
          '/Users/ada/.gemini/antigravity-cli/brain/conv-guard/.system_generated/logs/transcript.jsonl',
        cwd: '/Users/ada/repo',
        codexHome: null
      },
      host: { platform: 'darwin', codexHome: null, liveShell: 'posix' },
      settings: { agentPermissionDefault: 'own' }
    })
    expect(posixFork?.command).toContain(
      "--add-dir '/Users/ada/.gemini/antigravity-cli/brain/conv-guard/.system_generated/logs'"
    )
    expect(posixFork?.command).not.toContain('--conversation')

    const cmdSpaced =
      'C:\\Users\\Ada Lovelace\\App (x86) & %TEMP% Co\\brain\\conv-guard\\.system_generated\\logs\\transcript.jsonl'
    const cmdStartup = buildAntigravityReferenceStartup({
      session: { sessionId: 'conv-guard', filePath: cmdSpaced },
      cwd: null,
      platform: 'win32',
      shell: 'cmd',
      settings: { agentPermissionDefault: 'own' }
    })
    expect(
      parseCommandLineToArgvW(
        simulateCmdLineForCreateProcess(cmdStartup!.command, { TEMP: 'C:\\Expanded' })
      )
    ).toEqual([
      'agy',
      '--add-dir',
      'C:\\Users\\Ada Lovelace\\App (x86) & %TEMP% Co\\brain\\conv-guard\\.system_generated\\logs',
      '--prompt-interactive',
      antigravityTranscriptReferencePrompt(cmdSpaced)
    ])

    for (const shell of ['powershell', 'cmd'] as const) {
      for (const rejectedOverride of [
        'cmd /c agy',
        'cmd.exe /c agy',
        'cmd/c agy',
        shell === 'powershell'
          ? "& 'C:\\Windows\\System32\\cmd.exe' /c agy"
          : '"C:\\Windows\\System32\\cmd.exe" /c agy'
      ]) {
        expect(
          buildAntigravityReferenceStartup({
            session: { sessionId: 'conv-guard', filePath: cmdSpaced },
            cwd: null,
            platform: 'win32',
            shell,
            commandOverride: rejectedOverride,
            settings: { agentPermissionDefault: 'own' }
          })
        ).toBeNull()
      }
    }

    const unquotePs = (lit: string): string => lit.slice(1, -1).replace(/''/g, "'")
    const expectedModePrelude =
      "$m = [string](Get-Variable PSNativeCommandArgumentPassing -ValueOnly -ErrorAction Ignore); if (-not $m) { $m = if ($PSVersionTable.PSVersion.Major -gt 7 -or ($PSVersionTable.PSVersion.Major -eq 7 -and $PSVersionTable.PSVersion.Minor -ge 3)) { 'Standard' } else { 'Legacy' } }"
    const legacyNonBatchPattern =
      '(?:^|[\\\\/])(?:cmd|cscript|find|msiexec|sqlcmd|wscript)\\.exe$|\\.(?:js|vbs|wsf)$'
    const legacyNonBatchRegex = new RegExp(legacyNonBatchPattern, 'i')
    const psEnvs: {
      major: number
      minor: number
      mode: 'Legacy' | 'Windows' | 'Standard' | null
    }[] = [
      { major: 5, minor: 1, mode: null },
      { major: 7, minor: 2, mode: null },
      { major: 7, minor: 3, mode: null },
      { major: 7, minor: 4, mode: null },
      { major: 8, minor: 0, mode: null },
      { major: 7, minor: 4, mode: 'Legacy' },
      { major: 7, minor: 4, mode: 'Windows' },
      { major: 7, minor: 4, mode: 'Standard' }
    ]
    const evaluatePsArgExpr = (
      expr: string,
      psEnv: { major: number; minor: number; mode: 'Legacy' | 'Windows' | 'Standard' | null },
      resolvedPath: string | null
    ): string => {
      if (expr.startsWith("'")) {
        return unquotePs(expr)
      }
      const block = /^\$\(& \{ (.+?); (if \(\$m .+) \}\)$/.exec(expr)
      expect(block).not.toBeNull()
      const [, prelude, body] = block!
      expect(prelude).toBe(expectedModePrelude)
      const effectiveMode =
        psEnv.mode ??
        (psEnv.major > 7 || (psEnv.major === 7 && psEnv.minor >= 3) ? 'Standard' : 'Legacy')
      const fourBranch =
        /^if \(\$m -eq 'Standard'\) \{ ('(?:[^']|'')*') \} elseif \((.+?) -match '\\\.\(\?:bat\|cmd\)\$'\) \{ ('(?:[^']|'')*') \} elseif \(\$m -eq 'Windows' -and (.+?) -notmatch '([^']+)'\) \{ ('(?:[^']|'')*') \} else \{ ('(?:[^']|'')*') \}$/.exec(
          body!
        )
      if (fourBranch) {
        const [, stdLit, , batchLit, , nonBatchPat, winLit, legacyLit] = fourBranch
        expect(nonBatchPat).toBe(legacyNonBatchPattern)
        if (effectiveMode === 'Standard') {
          return unquotePs(stdLit!)
        }
        if (resolvedPath !== null && /\.(?:bat|cmd)$/i.test(resolvedPath)) {
          return unquotePs(batchLit!)
        }
        if (
          effectiveMode === 'Windows' &&
          (resolvedPath === null || !legacyNonBatchRegex.test(resolvedPath))
        ) {
          return unquotePs(winLit!)
        }
        return unquotePs(legacyLit!)
      }
      const twoBranch = /^if \((.+)\) \{ ('(?:[^']|'')*') \} else \{ ('(?:[^']|'')*') \}$/.exec(
        body!
      )
      expect(twoBranch).not.toBeNull()
      const [, cond, thenLit, elseLit] = twoBranch!
      if (cond === "$m -eq 'Standard'") {
        return effectiveMode === 'Standard' ? unquotePs(thenLit!) : unquotePs(elseLit!)
      }
      if (cond === "$m -in 'Standard','Windows'") {
        return effectiveMode === 'Standard' || effectiveMode === 'Windows'
          ? unquotePs(thenLit!)
          : unquotePs(elseLit!)
      }
      expect(cond).toContain("$m -ne 'Standard' -and (Get-Command -Name ")
      const isBatch =
        effectiveMode !== 'Standard' &&
        resolvedPath !== null &&
        /\.(?:bat|cmd)$/i.test(resolvedPath)
      return isBatch ? unquotePs(thenLit!) : unquotePs(elseLit!)
    }

    const psTranscripts = [
      {
        filePath: "C:\\Users\\First Last\\OneDrive - Ada's Corp\\transcript.jsonl",
        expectedDir: "C:\\Users\\First Last\\OneDrive - Ada's Corp"
      },
      {
        filePath: 'C:\\R&D\\logs\\transcript.jsonl',
        expectedDir: 'C:\\R&D\\logs'
      },
      {
        filePath: cmdSpaced,
        expectedDir:
          'C:\\Users\\Ada Lovelace\\App (x86) & %TEMP% Co\\brain\\conv-guard\\.system_generated\\logs'
      }
    ]
    const psCases: {
      commandOverride: string
      executable: string
      kind: 'extensionless' | 'exe' | 'batch' | 'legacyNonBatch'
      escapedLookup?: string
    }[] = [
      { commandOverride: 'agy', executable: 'agy', kind: 'extensionless' },
      { commandOverride: 'agy-wrapper', executable: 'agy-wrapper', kind: 'extensionless' },
      {
        commandOverride: "& 'C:\\Users\\jane.doe\\bin\\agy-wrapper'",
        executable: 'C:\\Users\\jane.doe\\bin\\agy-wrapper',
        kind: 'extensionless'
      },
      {
        commandOverride: "& 'C:\\Tools [x64]\\agy-wrapper'",
        executable: 'C:\\Tools [x64]\\agy-wrapper',
        kind: 'extensionless',
        escapedLookup: 'C:\\Tools `[x64`]\\agy-wrapper'
      },
      { commandOverride: 'agy.exe', executable: 'agy.exe', kind: 'exe' },
      {
        commandOverride: "& 'C:\\Program Files\\Antigravity\\agy.exe'",
        executable: 'C:\\Program Files\\Antigravity\\agy.exe',
        kind: 'exe'
      },
      { commandOverride: 'agy-wrapper.wsf', executable: 'agy-wrapper.wsf', kind: 'legacyNonBatch' },
      { commandOverride: 'agy-wrapper.cmd', executable: 'agy-wrapper.cmd', kind: 'batch' },
      {
        commandOverride: "& 'C:\\tools\\agy.cmd'",
        executable: 'C:\\tools\\agy.cmd',
        kind: 'batch'
      },
      {
        commandOverride: "& 'C:\\Program Files\\Antigravity\\agy.bat'",
        executable: 'C:\\Program Files\\Antigravity\\agy.bat',
        kind: 'batch'
      },
      {
        commandOverride: '& "C:\\Program Files\\Antigravity\\agy.cmd"',
        executable: 'C:\\Program Files\\Antigravity\\agy.cmd',
        kind: 'batch'
      }
    ]
    for (const { filePath, expectedDir } of psTranscripts) {
      for (const { commandOverride, executable, kind, escapedLookup } of psCases) {
        const psStartup = buildAntigravityReferenceStartup({
          session: { sessionId: 'conv-guard', filePath },
          cwd: null,
          platform: 'win32',
          shell: 'powershell',
          commandOverride,
          settings: { agentPermissionDefault: 'own' }
        })
        const match =
          /^(.+?) --add-dir (.+?) --prompt-interactive (\$\(& \{ .+\}\)|'(?:[^']|'')*')$/.exec(
            psStartup!.command
          )
        expect(match).not.toBeNull()
        const [, prog, dirExpr, promptExpr] = match!
        expect(prog).toBe(commandOverride)
        if (kind === 'exe') {
          expect(dirExpr!.startsWith("'")).toBe(true)
          expect(promptExpr).toContain("if ($m -in 'Standard','Windows')")
          expect(promptExpr).not.toContain('Get-Command')
          expect(
            evaluatePsArgExpr(promptExpr!, { major: 7, minor: 3, mode: null }, executable)
          ).toBe(antigravityTranscriptReferencePrompt(filePath))
          expect(
            evaluatePsArgExpr(promptExpr!, { major: 5, minor: 1, mode: null }, executable)
          ).toContain('\\"')
        } else if (kind === 'batch' || kind === 'legacyNonBatch') {
          expect(promptExpr).toContain("if ($m -eq 'Standard')")
          expect(promptExpr).not.toContain('Get-Command')
          expect(
            evaluatePsArgExpr(promptExpr!, { major: 7, minor: 3, mode: null }, executable)
          ).toBe(antigravityTranscriptReferencePrompt(filePath))
        } else {
          const lookupLiteral = `'${(escapedLookup ?? executable).replace(/'/g, "''")}'`
          expect(promptExpr).toContain(
            `Get-Command -Name ${lookupLiteral} -CommandType Application`
          )
        }
        const resolvedTargets =
          kind === 'extensionless'
            ? [`${executable}.exe`, `${executable}.cmd`, `${executable}.BAT`, null]
            : [executable]
        for (const resolvedPath of resolvedTargets) {
          const isBatchTarget = resolvedPath !== null && /\.(?:bat|cmd)$/i.test(resolvedPath)
          const isLegacyNonBatchTarget =
            resolvedPath !== null && legacyNonBatchRegex.test(resolvedPath)
          for (const psEnv of psEnvs) {
            const actualPassingStyle =
              psEnv.mode ??
              (psEnv.major > 7 || (psEnv.major === 7 && psEnv.minor >= 3) ? 'Standard' : 'Legacy')
            const runtimeModernPassing =
              actualPassingStyle === 'Standard' ||
              (actualPassingStyle === 'Windows' && !isBatchTarget && !isLegacyNonBatchTarget)
            const argv = [
              executable,
              '--add-dir',
              evaluatePsArgExpr(dirExpr!, psEnv, resolvedPath),
              '--prompt-interactive',
              evaluatePsArgExpr(promptExpr!, psEnv, resolvedPath)
            ]
            const rawLine = argv
              .map((arg) =>
                runtimeModernPassing
                  ? !/[\s"]/.test(arg)
                    ? arg
                    : `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
                  : /\s/.test(arg) && !(arg.length >= 2 && arg.startsWith('"') && arg.endsWith('"'))
                    ? `"${arg}"`
                    : arg
              )
              .join(' ')
            const effectiveLine =
              isBatchTarget && actualPassingStyle !== 'Standard'
                ? simulateCmdLineForCreateProcess(rawLine, { TEMP: 'C:\\Expanded' })
                : rawLine
            expect(parseCommandLineToArgvW(effectiveLine)).toEqual([
              executable,
              '--add-dir',
              expectedDir,
              '--prompt-interactive',
              antigravityTranscriptReferencePrompt(filePath)
            ])
          }
        }
        await expect(
          assertLegacyAiVaultResumeCommandAllowed(psStartup!.command, async () => undefined)
        ).resolves.toBeUndefined()
      }
    }
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(
        'agy --conversation conv-guard',
        async () => undefined
      )
    ).rejects.toThrow('agent_session_conflict')

    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    expect(() =>
      assertStructuredChatCliForkRuntimeCompatible(
        {
          platform: 'win32',
          pty: { shellOverride: 'powershell.exe', terminalWindowsWslDistro: 'Ubuntu' },
          workspacePath: 'C:\\repo'
        },
        'win32'
      )
    ).not.toThrow()
    expect(() =>
      assertStructuredChatCliForkRuntimeCompatible(
        {
          platform: 'win32',
          pty: { shellOverride: 'wsl.exe', terminalWindowsWslDistro: 'Ubuntu' },
          workspacePath: 'C:\\repo'
        },
        'win32'
      )
    ).toThrow('This session cannot be opened in the CLI.')

    const mobileFork = buildMobileTerminalChatFork({
      prepared: {
        useRealCodexHome: false,
        cliForkSource: {
          agent: 'antigravity',
          sourceAgent: 'antigravity',
          sessionId: 'conv-mobile',
          filePath:
            'C:\\Users\\ada\\.gemini\\antigravity-cli\\brain\\conv-mobile\\.system_generated\\logs\\transcript.jsonl',
          cwd: 'C:\\repo',
          codexHome: null,
          executionHostPlatform: 'win32'
        }
      },
      settings: createGlobalSettingsFixture({
        terminalWindowsShell: 'wsl.exe',
        terminalWindowsWslDistro: 'Ubuntu'
      }),
      runtime: {
        platform: 'win32',
        pty: { shellOverride: undefined, terminalWindowsWslDistro: 'Ubuntu' }
      }
    })
    expect(mobileFork.command).toContain('--add-dir')

    expect(() =>
      buildMobileTerminalChatFork({
        prepared: {
          useRealCodexHome: false,
          cliForkSource: {
            agent: 'claude',
            sourceAgent: 'claude',
            sessionId: '00000000-0000-4000-8000-000000000001',
            filePath: 'C:\\Users\\ada\\.claude\\projects\\repo\\session.jsonl',
            cwd: 'C:\\repo',
            codexHome: null,
            executionHostPlatform: 'win32'
          }
        },
        settings: createGlobalSettingsFixture({
          terminalWindowsShell: 'wsl.exe',
          terminalWindowsWslDistro: 'Ubuntu'
        }),
        runtime: {
          platform: 'win32',
          pty: { shellOverride: undefined, terminalWindowsWslDistro: 'Ubuntu' }
        }
      })
    ).toThrow('chat_fork_runtime_incompatible')
  })
})
