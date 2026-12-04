import type React from 'react'
import { Command } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { ClaudeIcon, MiniMaxIcon, OpenAIIcon, OpenCodeGoIcon } from '../accounts/provider-icons'

export function ProviderIcon({
  provider,
  size = 13
}: {
  provider: string
  size?: number
}): React.JSX.Element {
  if (provider === 'codex') {
    return <OpenAIIcon size={size} />
  }
  if (provider === 'opencode-go') {
    return <OpenCodeGoIcon size={size} />
  }
  if (provider === 'kimi') {
    return <AgentIcon agent="kimi" size={size} />
  }
  if (provider === 'antigravity') {
    return <AgentIcon agent="antigravity" size={size} />
  }
  if (provider === 'minimax') {
    return <MiniMaxIcon size={size} />
  }
  if (provider === 'grok') {
    return <AgentIcon agent="grok" size={size} />
  }
  if (provider === 'zcode') {
    return <AgentIcon agent="zcode" size={size} />
  }
  if (provider === 'muse') {
    return <AgentIcon agent="muse" size={size} />
  }
  if (provider === 'command-code') {
    return <Command size={size} aria-hidden />
  }
  if (provider === 'cursor') {
    return <AgentIcon agent="cursor" size={size} />
  }
  if (provider === 'copilot') {
    return <AgentIcon agent="copilot" size={size} />
  }
  if (provider === 'deepseek') {
    return <AgentIcon agent="dsh" size={size} />
  }
  return <ClaudeIcon size={size} />
}
