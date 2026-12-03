import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { chmod, copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { OperationDataCodec } from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import {
  isOperationObject,
  type OperationClaim,
  type OperationExecution,
  type OperationIdentity,
  type RegisteredOperation
} from './pipeline-operation-contract'
import { operationSha256 } from './pipeline-operation-registry'

export function supportsOperationProcess(operation: RegisteredOperation): boolean {
  const spec = operation.manifest.body.executor
  return (
    process.platform !== 'win32' &&
    spec.platform === `${process.platform}-${process.arch}` &&
    Object.keys(spec.allowedEnv).length === 0 &&
    spec.credentialRefs.length === 0 &&
    spec.argv.every(
      (arg) => typeof arg === 'string' || arg.installedArtifact === spec.artifact.path
    )
  )
}

async function fileDigest(path: string): Promise<string> {
  const digest = createHash('sha256')
  for await (const bytes of createReadStream(path)) {
    digest.update(bytes)
  }
  return digest.digest('hex')
}

export async function prepareOperationProcess(operation: RegisteredOperation) {
  if (!supportsOperationProcess(operation)) {
    throw new Error('operation_executor_unsupported')
  }
  const spec = operation.manifest.body.executor
  const source = await operation.program.installedInterpreter()
  const artifact = Buffer.from(await operation.program.installedArtifact())
  if (!isAbsolute(source) || operationSha256(artifact) !== spec.artifact.sha256) {
    throw new Error('operation_program_mismatch')
  }
  const cwd = await mkdtemp(join(tmpdir(), 'orca-operation-'))
  const program = join(cwd, 'interpreter')
  const artifactPath = join(cwd, spec.artifact.path)
  const dispose = () => rm(cwd, { recursive: true, force: true })
  try {
    await copyFile(source, program, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    await chmod(program, 0o500)
    if ((await fileDigest(program)) !== spec.interpreter.sha256) {
      throw new Error('operation_program_mismatch')
    }
    await writeFile(artifactPath, artifact, { flag: 'wx', mode: 0o400 })
    return {
      program,
      cwd,
      args: spec.argv.map((arg) => (typeof arg === 'string' ? arg : artifactPath)),
      dispose
    }
  } catch (error) {
    await dispose()
    throw error
  }
}

export async function executeOperationProcess(
  codec: OperationDataCodec,
  operation: RegisteredOperation,
  identity: OperationIdentity,
  claim: OperationClaim,
  prepared: Awaited<ReturnType<typeof prepareOperationProcess>>,
  signal?: AbortSignal
): Promise<OperationExecution> {
  const body = operation.manifest.body
  const base = {
    receiptId: `${identity.invocation.effectId}:execution:1`,
    executor: body.executor,
    runner: 'operation.argv@1' as const,
    claim,
    startedAt: Date.now()
  }
  const processResult = await runProcess({
    program: prepared.program,
    cwd: prepared.cwd,
    args: prepared.args,
    env: {},
    input: codec.encode(identity.request.inputs),
    timeoutMs: body.executor.timeoutMs,
    maxOutputBytes: body.executor.maxOutputBytes,
    captureStdoutAsBytes: true,
    killOnOutputLimit: true,
    proveTreeTermination: true,
    terminationBarrier: 'wait-for-posix-group',
    signal
  }).catch(() => undefined)
  const bytes = processResult?.stdoutBytes
  const receipt = {
    ...base,
    finishedAt: Date.now(),
    exitCode: processResult?.code ?? null,
    signal: processResult?.signal ?? null,
    timedOut: processResult?.timedOut ?? false,
    outputTruncated: processResult?.outputTruncated ?? false,
    terminationProof: processResult?.treeTerminationProof ?? null,
    stdoutBytes: bytes?.length ?? 0,
    stdoutDigest: bytes ? operationSha256(bytes) : null
  }
  if (processResult && (signal?.aborted || processResult.timedOut)) {
    return { ...receipt, state: 'interrupted', reason: 'operation_process_interrupted' }
  }
  if (processResult?.outputTruncated) {
    return { ...receipt, state: 'invalid_result', reason: 'operation_output_limit' }
  }
  if (processResult?.signal) {
    return { ...receipt, state: 'interrupted', reason: 'operation_process_interrupted' }
  }
  if (!processResult || processResult.code === null) {
    return { ...receipt, state: 'transport_failure', reason: 'operation_runner_unavailable' }
  }
  if (!body.executor.successExitCodes.includes(processResult.code)) {
    return { ...receipt, state: 'execution_failed', reason: 'operation_exit_code' }
  }
  if (!bytes) {
    return { ...receipt, state: 'invalid_result', reason: 'operation_result_invalid' }
  }
  try {
    const result = codec.decode(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    )
    codec.validateValue(body.result.schema, result)
    if (!isOperationObject(result)) {
      throw new Error('operation_result_invalid')
    }
    return { ...receipt, state: 'result', result }
  } catch {
    return { ...receipt, state: 'invalid_result', reason: 'operation_result_invalid' }
  }
}
