import { constants } from 'node:fs'
import { chmod, copyFile, lstat, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, relative, isAbsolute } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  decodePipelineJson,
  encodePipelineJson,
  pipelineJsonObject,
  type PipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import {
  WORKFLOW_COMMAND_ARG_BYTES,
  type WorkflowCommandDefinition
} from '../../../../shared/pipelines/v3/workflow-command-definition'
import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { observeLocalPipelineTarget } from './pipeline-local-targets'
import {
  exactWorkspacePath,
  hashCommandFile,
  readWorkspaceCommandScript,
  supportsWorkspaceCommandHost
} from './workflow-command-files'

export { supportsWorkspaceCommandHost } from './workflow-command-files'

const programLimit = 256 * 1024 * 1024
const logLimit = 32_768

export async function workspaceCommandTarget(workspace: PipelineV2Run['workspace']) {
  const target = await observeLocalPipelineTarget({ ...workspace, kind: 'git' }, 'workspace')
  if (target?.namespace !== 'workspace' || target.expected.kind !== 'existing') {
    throw new Error('pipeline_command_workspace_changed')
  }
  return target
}

async function commandProgram(path: string, root?: string) {
  if (!supportsWorkspaceCommandHost()) {
    throw new Error('pipeline_command_host_unsupported')
  }
  const program = await realpath(path).catch(() => undefined)
  if (!program) {
    throw new Error('pipeline_command_program_unavailable')
  }
  const installed = await stat(program)
  const location = root === undefined ? '..' : relative(root, program)
  const fromWorkspace = !isAbsolute(location) && location.split('/')[0] !== '..'
  if (
    !installed.isFile() ||
    installed.size > programLimit ||
    !(installed.mode & 0o111) ||
    fromWorkspace
  ) {
    throw new Error('pipeline_command_program_unavailable')
  }
  return program
}

export async function pinWorkspaceCommandProgram(path: string, root?: string) {
  const program = await commandProgram(path, root)
  const { sha256 } = await hashCommandFile(program, programLimit, 'program')
  return { path: program, sha256 }
}

async function workspaceCommandFiles(definition: WorkflowCommandDefinition, root: string) {
  const cwd = await exactWorkspacePath(root, definition.cwd)
  if (!(await stat(cwd)).isDirectory()) {
    throw new Error('pipeline_command_workspace_path')
  }
  const script =
    definition.script && (await readWorkspaceCommandScript(root, definition.script.path))
  if (script && script.sha256 !== definition.script?.sha256) {
    throw new Error('pipeline_command_script_changed')
  }
  await assertArtifactAbsent(definition, root)
  return { cwd, script: script?.script }
}

async function assertArtifactAbsent({ result }: WorkflowCommandDefinition, root: string) {
  if (result.kind !== 'artifact') {
    return
  }
  const artifact = await exactWorkspacePath(root, result.path, true)
  const exists = await lstat(artifact).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return undefined
    }
    throw error
  })
  if (exists) {
    throw new Error('pipeline_command_artifact_exists')
  }
}

export async function previewWorkspaceCommand(
  definition: WorkflowCommandDefinition,
  workspace?: string
) {
  const root = workspace === undefined ? undefined : await realpath(workspace)
  const program = await pinWorkspaceCommandProgram(definition.program.path, root)
  if (program.sha256 !== definition.program.sha256) {
    throw new Error('pipeline_command_program_changed')
  }
  if (root !== undefined) {
    await workspaceCommandFiles(definition, root)
  }
}

export async function prepareWorkspaceCommand(
  definition: WorkflowCommandDefinition,
  workspace: string,
  inputs: PipelineJsonObject
) {
  const root = await realpath(workspace)
  const source = await commandProgram(definition.program.path, root)
  const { cwd, script } = await workspaceCommandFiles(definition, root)
  const args = definition.argv.map((arg) => {
    if (typeof arg === 'string') {
      return arg
    }
    const value = Object.hasOwn(inputs, arg.input) ? inputs[arg.input] : undefined
    if (value === undefined || (value !== null && typeof value === 'object')) {
      throw new Error('pipeline_command_input_invalid')
    }
    const argument = typeof value === 'string' ? value : encodePipelineJson(value)
    if (Buffer.byteLength(argument) > WORKFLOW_COMMAND_ARG_BYTES || argument.includes('\0')) {
      throw new Error('pipeline_command_input_invalid')
    }
    return argument
  })
  const input = definition.input === 'stdin-json' ? encodePipelineJson(inputs) : undefined
  const snapshot = await mkdtemp(join(await realpath(tmpdir()), 'orca-workspace-command-'))
  const program = join(snapshot, 'program')
  const dispose = () => rm(snapshot, { recursive: true, force: true })
  try {
    await copyFile(source, program, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    await chmod(program, 0o500)
    if (
      (await hashCommandFile(program, programLimit, 'program')).sha256 !== definition.program.sha256
    ) {
      throw new Error('pipeline_command_program_changed')
    }
    if (definition.script && script) {
      const path = join(snapshot, `script-${basename(definition.script.path)}`)
      await writeFile(path, script, { flag: 'wx', mode: 0o400 })
      args.unshift(path)
    }
    return { program, cwd, args, input, root, dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}

type PreparedCommand = Awaited<ReturnType<typeof prepareWorkspaceCommand>>

export async function assertWorkspaceCommandLaunch(
  definition: WorkflowCommandDefinition,
  workspace: string,
  { root, cwd }: PreparedCommand
) {
  if ((await realpath(workspace)) !== root || (await realpath(cwd)) !== cwd) {
    throw new Error('pipeline_command_workspace_path')
  }
  await assertArtifactAbsent(definition, root)
}

export async function executeWorkspaceCommand(
  definition: WorkflowCommandDefinition,
  { program, cwd, args, input }: PreparedCommand
) {
  return runProcess({
    program,
    cwd,
    args,
    input,
    env: {},
    timeoutMs: definition.timeoutMs,
    maxOutputBytes: definition.result.kind === 'json' ? definition.result.maxBytes : logLimit,
    killOnOutputLimit: true,
    captureStdoutAsBytes: true,
    proveTreeTermination: true,
    terminationBarrier: 'wait-for-posix-group'
  })
}

export async function workspaceCommandOutput(
  { result }: WorkflowCommandDefinition,
  root: string,
  stdout: Uint8Array | undefined
): Promise<PipelineJsonObject> {
  if (result.kind === 'exit') {
    return { exitCode: 0 }
  }
  if (result.kind === 'artifact') {
    const { path, maxBytes } = result
    const { bytes, sha256 } = await hashCommandFile(
      await exactWorkspacePath(root, path),
      maxBytes,
      'artifact'
    )
    return { path, bytes, sha256 }
  }
  const value = decodePipelineJson(
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout)
  )
  if (!pipelineJsonObject(value)) {
    throw new Error('pipeline_command_result_invalid')
  }
  return value
}
