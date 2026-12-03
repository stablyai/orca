import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { WorkflowCommandDefinition } from '../../../../shared/pipelines/v3/workflow-command-definition'
import type {
  CommandPreparationInput,
  CommandPreparationResult
} from '../../../../shared/pipelines/v3/workflow-command-preparation'
import { sameTargetExpectation } from '../../../../shared/pipelines/v3/pipeline-v3-target'
import type { PipelineResourceWorkspace } from './pipeline-local-targets'
import {
  commandNoFollowAny,
  decodeCommandScript,
  exactWorkspacePath,
  readWorkspaceCommandScript,
  supportsWorkspaceCommandHost,
  updateWorkspaceCommandScript
} from './workflow-command-files'
import { pinWorkspaceCommandProgram, workspaceCommandTarget } from './workflow-command-process'
import { workflowCommandError } from './workflow-command-execution'

const programPath = WorkflowCommandDefinition.shape.program.shape.path
const scriptPath = WorkflowCommandDefinition.shape.script.unwrap().shape.path

async function writeNewScript(
  root: string,
  path: string,
  text: string,
  assertWorkspace: () => Promise<void>,
  assertScope: () => void
) {
  const candidate = await exactWorkspacePath(root, path, true)
  await assertWorkspace()
  assertScope()
  const file = await open(
    candidate,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | commandNoFollowAny,
    0o644
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EEXIST') {
      throw new Error('pipeline_command_script_exists')
    }
    if (error.code === 'ELOOP') {
      throw new Error('pipeline_command_workspace_path')
    }
    throw error
  })
  const created = await file.stat().catch(() => undefined)
  const isCreatedFile = async () => {
    const named = await lstat(candidate)
    return created && named.dev === created.dev && named.ino === created.ino
  }
  try {
    await assertWorkspace()
    await exactWorkspacePath(root, path)
    if (!(await isCreatedFile())) {
      throw new Error('pipeline_command_file_changed')
    }
    assertScope()
    await file.writeFile(text, 'utf8')
  } catch (error) {
    const matches = await exactWorkspacePath(root, path)
      .then(isCreatedFile)
      .catch(() => false)
    if (matches) {
      await unlink(candidate).catch(() => undefined)
    }
    throw error
  } finally {
    await file.close()
  }
}

export async function prepareCommandFile(
  input: CommandPreparationInput,
  ports: {
    assertScope(): void
    lookupWorkspace(id: string): Promise<PipelineResourceWorkspace | undefined>
    chooseFile(kind: 'program' | 'script', root: string): Promise<string | undefined>
  }
): Promise<CommandPreparationResult> {
  const { action } = input
  const writing = action.kind === 'writeScript' || action.kind === 'updateScript'
  const fallback =
    action.kind === 'program'
      ? 'pipeline_command_program_unavailable'
      : writing
        ? 'pipeline_command_script_write_failed'
        : 'pipeline_command_script_unavailable'
  try {
    if (!supportsWorkspaceCommandHost()) {
      throw new Error('pipeline_command_host_unsupported')
    }
    async function readWorkspace() {
      ports.assertScope()
      const workspace = await ports.lookupWorkspace(input.workspaceId)
      if (
        !workspace ||
        workspace.kind !== 'git' ||
        workspace.hostId !== 'local' ||
        workspace.id !== input.workspaceId ||
        workspace.projectId !== input.projectId ||
        workspace.instanceId !== input.workspaceInstanceId
      ) {
        throw new Error('pipeline_workspace_instance_changed')
      }
      const directory = await lstat(workspace.path).catch(() => undefined)
      if (!directory?.isDirectory()) {
        throw new Error('pipeline_workspace_instance_changed')
      }
      return {
        root: await realpath(workspace.path),
        registeredPath: workspace.path,
        expected: (await workspaceCommandTarget({ ...workspace, hostId: 'local' })).expected
      }
    }
    const { root, registeredPath, expected } = await readWorkspace()
    async function assertWorkspace() {
      const current = await readWorkspace()
      if (current.root !== root || !sameTargetExpectation(current.expected, expected)) {
        throw new Error('pipeline_workspace_instance_changed')
      }
      ports.assertScope()
    }

    const selected =
      action.path ??
      (action.kind === 'program' || action.kind === 'script'
        ? await ports.chooseFile(action.kind, root)
        : undefined)
    if (!selected) {
      return { kind: 'canceled' }
    }
    if (!action.path) {
      await assertWorkspace()
    }
    if (action.kind === 'program') {
      if (!programPath.safeParse(selected).success) {
        throw new Error('pipeline_command_program_unavailable')
      }
      const pin = await pinWorkspaceCommandProgram(selected, root)
      await assertWorkspace()
      if (!programPath.safeParse(pin.path).success) {
        throw new Error('pipeline_command_program_unavailable')
      }
      return { kind: 'pinned', pin }
    }

    const fromRoot = relative(root, selected)
    const path = action.path
      ? action.path
      : scriptPath.safeParse(fromRoot).success
        ? fromRoot
        : relative(registeredPath, selected)
    if ((!action.path && !isAbsolute(selected)) || !scriptPath.safeParse(path).success) {
      throw new Error('pipeline_command_workspace_path')
    }
    if (writing) {
      decodeCommandScript(Buffer.from(action.text))
    }
    if (action.kind === 'writeScript') {
      await writeNewScript(root, path, action.text, assertWorkspace, ports.assertScope)
    }
    if (action.kind === 'updateScript') {
      await updateWorkspaceCommandScript(root, path, {
        sha256: action.sha256,
        text: action.text,
        assertWorkspace
      })
    }
    const { sha256, script } = await readWorkspaceCommandScript(root, path)
    await assertWorkspace()
    if (!script) {
      throw new Error('pipeline_command_script_unavailable')
    }
    if (
      (writing && sha256 !== createHash('sha256').update(action.text).digest('hex')) ||
      (action.kind === 'readScript' && sha256 !== action.sha256)
    ) {
      throw new Error('pipeline_command_script_changed')
    }
    return { kind: 'script', pin: { path, sha256 }, text: decodeCommandScript(script) }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code === 'ELOOP' || (action.kind === 'writeScript' && code === 'ENOENT')) {
      return { kind: 'failed', reason: 'pipeline_command_workspace_path' }
    }
    if (action.kind === 'updateScript' && code === 'ENOENT') {
      return { kind: 'failed', reason: 'pipeline_command_script_changed' }
    }
    return { kind: 'failed', reason: workflowCommandError(error, fallback) }
  }
}
