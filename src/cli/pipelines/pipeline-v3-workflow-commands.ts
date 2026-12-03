import type { HandlerGroup } from '../dispatch/handler-group-manifest'
import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

const scopeFlags = ['project-id', 'runtime-id']
const documentFlags = ['input-file', 'input-json']
const workspaceFlags = ['workspace-id', 'instance-id']
const releaseFlags = ['release-id', 'version', 'digest']
export const WORKFLOW_COMMANDS = {
  discover: {
    method: 'template.discover',
    flags: [...scopeFlags, 'author-agent'],
    usage: '[--project-id <id>] [--runtime-id <id>] [--author-agent <id>]',
    summary: 'Discover workflow schema and execution capabilities'
  },
  save: {
    method: 'template.save',
    flags: [...scopeFlags, 'request-id', 'expected-revision', ...documentFlags],
    usage:
      '--project-id <id> --request-id <id> --expected-revision <n> --input-file <draft.json|->',
    summary: 'Save a portable workflow draft'
  },
  load: {
    method: 'template.load',
    flags: [...scopeFlags, 'draft-id'],
    usage: '--project-id <id> --draft-id <id>',
    summary: 'Export the saved workflow draft as portable JSON'
  },
  generate: {
    method: 'template.generate',
    flags: [
      ...scopeFlags,
      'draft-id',
      'release-id',
      'description',
      'author-agent',
      'connection-id',
      'model',
      'effort'
    ],
    usage:
      '--project-id <id> --draft-id <id> --release-id <id> --description <text> --author-agent <id> --connection-id <id> --model <id> [--effort <level>]',
    summary: 'Generate an editable workflow draft with the selected model connection'
  },
  preview: {
    method: 'template.preview',
    flags: [...scopeFlags, 'draft-id', 'expected-revision', ...workspaceFlags, ...documentFlags],
    usage: '--project-id <id> --draft-id <id> --expected-revision <n>',
    summary: 'Validate stages, inspect targets, and preview changes for publication'
  },
  run: {
    method: 'run.start',
    flags: [...scopeFlags, ...workspaceFlags, ...releaseFlags, 'request-id', ...documentFlags],
    usage:
      '--project-id <id> --release-id <id> --version <n> --digest <sha256> --workspace-id <id> --instance-id <id> --request-id <id> --input-file <inputs.json|->',
    summary: 'Run a published workflow with typed inputs'
  },
  status: {
    method: 'run.status',
    flags: [...scopeFlags, 'run-id'],
    usage: '--project-id <id> --run-id <id>',
    summary: 'Read a workflow run, observed results, and validated exports'
  }
} as const
export type WorkflowCommand = keyof typeof WORKFLOW_COMMANDS

export const PIPELINE_V3_WORKFLOW_COMMAND_SPECS: CommandSpec[] = Object.entries(
  WORKFLOW_COMMANDS
).map(([verb, spec]) => ({
  path: ['pipeline', 'workflow', verb],
  summary: spec.summary,
  usage: `orca pipeline workflow ${verb} --api-version 3${spec.usage ? ` ${spec.usage}` : ''} [--json]`,
  allowedFlags: [...LOCAL_COMMAND_FLAGS, 'api-version', ...spec.flags]
}))

export const PIPELINE_V3_WORKFLOW_HANDLER_GROUP: HandlerGroup = {
  name: 'pipeline-v3-workflow',
  keys: Object.keys(WORKFLOW_COMMANDS).map((verb) => `pipeline workflow ${verb}`),
  load: async () => (await import('./pipeline-v3-workflow.js')).PIPELINE_V3_WORKFLOW_HANDLERS
}
