import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { OUTBOUND_AGENT_EVENT_TYPES } from '#shared/outbound-webhooks/outbound-webhook-types'
import { OrcaRpcClientError, type OrcaRpcClient } from './orca-client'

export type McpToolDefinition = {
  name: string
  description: string
  schema: z.ZodType
  readOnly?: boolean
  destructive?: boolean
  run: (
    client: OrcaRpcClient,
    input: Record<string, unknown>,
    signal: AbortSignal
  ) => Promise<unknown>
}

const eventTypeEnum = z.enum(OUTBOUND_AGENT_EVENT_TYPES)
const nonEmptyId = z.string().trim().min(1).max(512)

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function formatWebhookRpcError(error: unknown): never {
  if (isMethodMissing(error, HOSTS_BEFORE.v1_4_328)) {
    throw new OrcaRpcClientError(
      'unsupported_host',
      'Connected Orca host does not support outbound webhooks yet. Upgrade Orca on the host.'
    )
  }
  if (error instanceof OrcaRpcClientError && error.code === 'forbidden') {
    throw new OrcaRpcClientError(
      'missing_grant',
      'This paired client lacks the outbound-webhooks grant. Re-pair with `orca pair --address <host> --grant-webhooks` on the Orca host.'
    )
  }
  throw error
}

export const ORCA_MCP_TOOLS: readonly McpToolDefinition[] = [
  // Discovery (6)
  {
    name: 'host_status',
    description: 'Check Orca runtime connectivity, version, host name and advertised capabilities.',
    schema: z.strictObject({}),
    readOnly: true,
    run: (client, _input, signal) => client.call('status.get', undefined, { signal })
  },
  {
    name: 'project_list',
    description: 'List Git repositories and projects registered on the connected Orca host.',
    schema: z.strictObject({}),
    readOnly: true,
    run: (client, _input, signal) => client.call('repo.list', {}, { signal })
  },
  {
    name: 'workspace_list',
    description: 'List workspaces (Git worktrees and folders) on the connected Orca host.',
    schema: z.strictObject({
      repo: z.string().trim().min(1).max(512).optional()
    }),
    readOnly: true,
    run: (client, input, signal) =>
      client.call('worktree.list', input.repo ? { repo: input.repo } : {}, { signal })
  },
  {
    name: 'agent_list',
    description: 'List running or recent agents and their current status.',
    schema: z.strictObject({
      worktreeId: nonEmptyId.optional(),
      state: z.enum(['working', 'blocked', 'waiting', 'done']).optional()
    }),
    readOnly: true,
    run: (client, input, signal) => client.call('agent.list', input, { signal })
  },
  {
    name: 'agent_installed',
    description: 'List coding agent CLIs installed and available on the Orca host.',
    schema: z.strictObject({
      worktreeId: nonEmptyId.optional(),
      repoId: nonEmptyId.optional()
    }),
    readOnly: true,
    run: (client, input, signal) =>
      client.call(
        'preflight.installedAgents',
        {
          ...(input.worktreeId ? { worktreeId: input.worktreeId } : {}),
          ...(input.repoId ? { repoId: input.repoId } : {})
        },
        { signal }
      )
  },
  {
    name: 'terminal_list',
    description: 'List terminals in a workspace or across the Orca host.',
    schema: z.strictObject({
      worktree: nonEmptyId.optional(),
      limit: z.number().int().min(1).max(100).optional()
    }),
    readOnly: true,
    run: (client, input, signal) =>
      client.call(
        'terminal.list',
        {
          ...(input.worktree ? { worktree: input.worktree } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          includeVisualLayouts: false,
          includePreview: false
        },
        { signal }
      )
  },

  // Operations (6)
  {
    name: 'workspace_create',
    description:
      'Create a new Git worktree workspace on the Orca host, optionally launching an agent.',
    schema: z.strictObject({
      repo: nonEmptyId.describe(
        'Repository selector such as id:<repoId>, name:<name>, or path:<path>.'
      ),
      name: z.string().trim().min(1).max(128).optional(),
      baseBranch: z.string().trim().min(1).max(256).optional(),
      agent: z.string().trim().min(1).max(64).optional(),
      prompt: z.string().min(1).max(32_768).optional(),
      setup: z.enum(['run', 'skip', 'inherit']).optional()
    }),
    run: (client, input, signal) => {
      const createPayload = {
        repo: input.repo,
        ...(input.name ? { name: input.name } : {}),
        ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
        ...(input.setup ? { setup: input.setup } : {})
      }
      const promptText = optionalString(input.prompt)
      if (input.agent) {
        return client.call(
          'agent.launch',
          {
            agent: input.agent,
            target: { kind: 'create-worktree', create: createPayload },
            ...(promptText ? { prompt: { text: promptText, delivery: 'submit' } } : {})
          },
          { signal, timeoutMs: 60_000 }
        )
      }
      return client.call('worktree.create', createPayload, { signal, timeoutMs: 60_000 })
    }
  },
  {
    name: 'agent_launch',
    description: 'Start a coding agent in an existing workspace with an optional initial prompt.',
    schema: z.strictObject({
      agent: z.string().trim().min(1).max(64),
      worktree: nonEmptyId.describe(
        'Workspace selector (id, identity:wt2, name, branch, folder, or path).'
      ),
      prompt: z.string().min(1).max(32_768).optional(),
      model: z.string().trim().min(1).max(128).optional(),
      effort: z.string().trim().min(1).max(64).optional(),
      surface: z.enum(['chat', 'terminal']).optional()
    }),
    run: (client, input, signal) => {
      const model = optionalString(input.model)
      const effort = optionalString(input.effort)
      const promptText = optionalString(input.prompt)
      const sessionOptions: Record<string, string> = {
        ...(model ? { model } : {}),
        ...(effort ? { reasoningEffort: effort } : {})
      }
      return client.call(
        'agent.launch',
        {
          agent: input.agent,
          target: { kind: 'existing', worktree: input.worktree },
          ...(promptText ? { prompt: { text: promptText, delivery: 'submit' } } : {}),
          ...(Object.keys(sessionOptions).length > 0 ? { sessionOptions } : {}),
          ...(input.surface ? { surface: input.surface } : {})
        },
        { signal, timeoutMs: 60_000 }
      )
    }
  },
  {
    name: 'agent_send',
    description: 'Send a follow-up message to a structured Orca chat agent by its Orca agent ID.',
    schema: z.strictObject({
      id: nonEmptyId.describe('Orca agent conversation ID from agent_list.'),
      text: z.string().min(1).max(32_768),
      now: z.boolean().optional().describe('Steer the running turn instead of queueing behind it.'),
      requestId: z
        .string()
        .trim()
        .min(1)
        .max(128)
        .optional()
        .describe('Optional idempotency request ID for safe retries.')
    }),
    run: (client, input, signal) =>
      client.call(
        'agent.send',
        {
          id: input.id,
          text: input.text,
          ...(input.now !== undefined ? { now: input.now } : {})
        },
        { signal, orchestrationRequestId: optionalString(input.requestId) ?? randomUUID() }
      )
  },
  {
    name: 'agent_read',
    description: 'Read recent messages from an Orca agent conversation by ID.',
    schema: z.strictObject({
      id: nonEmptyId.describe('Orca agent conversation ID from agent_list.'),
      limit: z.number().int().min(1).max(100).optional()
    }),
    readOnly: true,
    run: (client, input, signal) => client.call('agent.read', input, { signal })
  },
  {
    name: 'terminal_read',
    description: 'Read bounded output or current screen snapshot from a terminal handle.',
    schema: z.strictObject({
      terminal: nonEmptyId.describe('Runtime-issued terminal handle from terminal_list.'),
      limit: z.number().int().min(1).max(500).optional(),
      screen: z.boolean().optional()
    }),
    readOnly: true,
    run: (client, input, signal) =>
      client.call(
        'terminal.read',
        {
          terminal: input.terminal,
          ...(input.limit !== undefined ? { limit: input.limit } : { limit: 200 }),
          ...(input.screen ? { screen: true } : {})
        },
        { signal }
      )
  },
  {
    name: 'terminal_send',
    description: 'Send explicit text input to a terminal handle (optionally pressing Enter).',
    schema: z.strictObject({
      terminal: nonEmptyId,
      text: z.string().min(1).max(8_192),
      enter: z.boolean().optional()
    }),
    destructive: true,
    run: (client, input, signal) =>
      client.call(
        'terminal.send',
        {
          terminal: input.terminal,
          text: input.text,
          enter: input.enter ?? true
        },
        { signal }
      )
  },

  // Outbound Webhooks (5)
  {
    name: 'webhook_register',
    description:
      'Register an outbound webhook on Orca to receive signed HTTP POST callbacks when agent lifecycle events occur.',
    schema: z.strictObject({
      url: z.string().trim().min(1).max(4096),
      events: z.array(eventTypeEnum).min(1).max(OUTBOUND_AGENT_EVENT_TYPES.length),
      filters: z
        .strictObject({
          workspaceId: nonEmptyId.optional(),
          sessionId: nonEmptyId.optional(),
          dispatchId: nonEmptyId.optional(),
          agent: z.string().trim().min(1).max(128).optional()
        })
        .optional(),
      name: z.string().trim().min(1).max(128).optional(),
      secret: z
        .string()
        .min(38)
        .max(94)
        .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
        .optional()
        .describe('Optional whsec_<base64> signing secret. Omit to have Orca generate one once.'),
      enabled: z.boolean().optional(),
      operationId: z.string().trim().min(1).max(128).optional()
    }),
    run: async (client, input, signal) => {
      try {
        return await client.call('outboundWebhooks.register', input, { signal })
      } catch (error) {
        formatWebhookRpcError(error)
      }
    }
  },
  {
    name: 'webhook_list',
    description:
      'List outbound agent-event webhooks registered on the Orca host (secrets redacted).',
    schema: z.strictObject({
      includeDisabled: z.boolean().optional()
    }),
    readOnly: true,
    run: async (client, input, signal) => {
      try {
        return await client.call('outboundWebhooks.list', input, { signal })
      } catch (error) {
        formatWebhookRpcError(error)
      }
    }
  },
  {
    name: 'webhook_update',
    description:
      'Update events, filters, enabled state, or rotate signing secret for an outbound webhook.',
    schema: z.strictObject({
      id: nonEmptyId,
      name: z.string().trim().min(1).max(128).nullable().optional(),
      events: z.array(eventTypeEnum).min(1).max(OUTBOUND_AGENT_EVENT_TYPES.length).optional(),
      filters: z
        .strictObject({
          workspaceId: nonEmptyId.optional(),
          sessionId: nonEmptyId.optional(),
          dispatchId: nonEmptyId.optional(),
          agent: z.string().trim().min(1).max(128).optional()
        })
        .optional(),
      enabled: z.boolean().optional(),
      rotateSecret: z.boolean().optional()
    }),
    run: async (client, input, signal) => {
      try {
        return await client.call('outboundWebhooks.update', input, { signal })
      } catch (error) {
        formatWebhookRpcError(error)
      }
    }
  },
  {
    name: 'webhook_delete',
    description: 'Delete an outbound webhook subscription and cancel any queued retries.',
    schema: z.strictObject({
      id: nonEmptyId
    }),
    destructive: true,
    run: async (client, input, signal) => {
      try {
        return await client.call('outboundWebhooks.delete', input, { signal })
      } catch (error) {
        formatWebhookRpcError(error)
      }
    }
  },
  {
    name: 'webhook_test',
    description: 'Send a synthetic signed test event to an existing outbound webhook subscription.',
    schema: z.strictObject({
      id: nonEmptyId
    }),
    run: async (client, input, signal) => {
      try {
        return await client.call('outboundWebhooks.test', input, { signal })
      } catch (error) {
        formatWebhookRpcError(error)
      }
    }
  }
]
