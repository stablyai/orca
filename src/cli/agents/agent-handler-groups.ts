import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const AGENT_HANDLER_GROUPS: readonly HandlerGroup[] = [
  {
    name: 'agent-hooks',
    keys: ['agent hooks prepare-codex', 'agent hooks status', 'agent hooks off', 'agent hooks on'],
    load: async () => (await import('./agent-hooks.js')).AGENT_HOOK_HANDLERS
  },
  {
    name: 'agent-hook-question',
    keys: ['agent hooks question', 'agent hooks answer'],
    load: async () => (await import('./agent-hook-question.js')).AGENT_HOOK_QUESTION_HANDLERS
  },
  {
    name: 'agent-launch',
    keys: ['agent launch', 'agent resume'],
    load: async () => (await import('./agent-launch.js')).AGENT_LAUNCH_HANDLERS
  },
  {
    name: 'installed-agents',
    keys: ['agent installed'],
    load: async () => (await import('./installed-agents.js')).INSTALLED_AGENT_HANDLERS
  },
  {
    name: 'agent-models',
    keys: ['agent models'],
    load: async () => (await import('./agent-models.js')).AGENT_MODEL_HANDLERS
  },
  {
    name: 'agent-conversations',
    keys: ['agent list', 'agent show', 'agent read'],
    load: async () => (await import('./agent-conversations.js')).AGENT_CONVERSATION_HANDLERS
  },
  {
    name: 'agent-send-wait',
    keys: ['agent send', 'agent wait'],
    load: async () => (await import('./agent-send-wait.js')).AGENT_SEND_WAIT_HANDLERS
  },
  {
    name: 'chat',
    keys: ['chat rename'],
    load: async () => (await import('./chat.js')).CHAT_HANDLERS
  }
]
