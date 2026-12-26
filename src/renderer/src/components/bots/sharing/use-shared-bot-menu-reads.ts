// What a shared agent's + menu reads from its owner's computer each time it opens here, so the menu
// follows what that computer offers now: the agents for a new chat, and the Windows shells it starts.
import { useCallback, useEffect, useState } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotNewChatAgent } from '../../../../../shared/bots/settings/bot-agent-choices'
import {
  BUILT_IN_WINDOWS_TERMINAL_SHELLS,
  type BuiltInWindowsTerminalShell
} from '../../../../../shared/shell/launch/windows-terminal-shell'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'

/** The owner's list, or null when its computer didn't answer with one. */
export async function readSharedBotOwnerAgents(bot: Bot): Promise<BotNewChatAgent[] | null> {
  try {
    const { newChatAgents } = await callBotRpc<{ newChatAgents?: BotNewChatAgent[] }>(
      bot,
      'bots.agentChoices'
    )
    return newChatAgents && newChatAgents.length > 0 ? newChatAgents : null
  } catch (error) {
    console.warn('[shared-agents] could not read the owner’s agents', error)
    return null
  }
}

/** The Windows shells the owner's computer would start in `worktreeId`, default first; empty off
 *  Windows, null when it didn't answer (an older host has no such method). */
async function readSharedBotHostShells(
  bot: Bot,
  worktreeId: string
): Promise<BuiltInWindowsTerminalShell[] | null> {
  try {
    const { shells } = await callBotRpc<{ shells?: unknown[] }>(
      bot,
      'session.tabs.terminalShellChoices',
      { worktree: toRuntimeWorktreeSelector(worktreeId) }
    )
    // A shell this build can't name is dropped rather than failing the whole answer.
    return (shells ?? []).filter((shell): shell is BuiltInWindowsTerminalShell =>
      BUILT_IN_WINDOWS_TERMINAL_SHELLS.some((known) => known === shell)
    )
  } catch {
    return null
  }
}

/** The last answer `read` gave while this menu was mounted, else null; each open reads it again,
 *  and a read that fails leaves the last answer. */
function useSharedBotMenuRead<T>(
  bot: Bot | null,
  shared: boolean,
  menuOpen: boolean,
  readKey: string,
  read: (bot: Bot) => Promise<T | null>
): T | null {
  const key = bot && shared ? `${botRefKey(bot)}\n${readKey}` : null
  const [answer, setAnswer] = useState<{ key: string; value: T } | null>(null)
  useEffect(() => {
    if (!bot || !key || !menuOpen) {
      return
    }
    let live = true
    void read(bot).then((value) => {
      if (live && value !== null) {
        setAnswer({ key, value })
      }
    })
    return () => {
      live = false
    }
  }, [bot, key, menuOpen, read])
  return answer?.key === key ? answer.value : null
}

export function useSharedBotOwnerAgents(
  bot: Bot | null,
  shared: boolean,
  menuOpen: boolean
): readonly BotNewChatAgent[] | null {
  return useSharedBotMenuRead(bot, shared, menuOpen, '', readSharedBotOwnerAgents)
}

export function useSharedBotHostShells(
  bot: Bot | null,
  shared: boolean,
  menuOpen: boolean,
  worktreeId: string
): readonly BuiltInWindowsTerminalShell[] | null {
  const read = useCallback((host: Bot) => readSharedBotHostShells(host, worktreeId), [worktreeId])
  return useSharedBotMenuRead(bot, shared, menuOpen, worktreeId, read)
}
