import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  SkillBundleInstallProgressSchema,
  SkillBundleInstallResultSchema,
  type SkillBundleInstallProgress,
  type SkillBundleInstallRequest,
  type SkillBundleInstallResult
} from '#shared/skills/installation/skill-bundle-install-contract'
import {
  SkillInstallResultSchema,
  type SkillInstallRequest,
  type SkillInstallResult
} from '#shared/skills/installation/skill-install-contract'
import { callRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'
import { transferSkillPackageToRuntime } from './skill-client-mediated-transfer'
import { SkillInstallFailureSchema } from '#shared/skills/installation/skill-install-failure'
import { SkillInstallOperationError } from '../install/skill-install-operation-error'
import { startSkillInstallProgressPolling } from './skill-install-progress-polling'
import { retrySkillTransferRpc, throwIfSkillTransferCancelled } from './skill-transfer-rpc-retry'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '#shared/remote-runtime/remote-runtime-client-error-classification'

const DIRECT_DOWNLOAD_FAILURE = 'skill-download-transport-failed'
const DEVELOPMENT_DOWNLOAD_POLICY_FAILURES = new Set([
  'skill-download-url-rejected',
  'skill-download-origin-rejected'
])

async function install(
  userDataPath: string,
  environmentId: string,
  request: SkillInstallRequest | SkillBundleInstallRequest,
  signal?: AbortSignal
): Promise<RuntimeRpcResponse<unknown>> {
  throwIfSkillTransferCancelled(signal)
  const method = 'selectedSkillIds' in request ? 'skills.installBundle' : 'skills.install'
  const args = [userDataPath, environmentId, method, request, 5 * 60_000] as const
  const cancel = () => {
    void callRuntimeEnvironment(
      userDataPath,
      environmentId,
      'skills.cancelInstall',
      { operationId: request.operationId },
      15_000
    ).catch(() => undefined)
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    return await callRuntimeEnvironment(...args, undefined, undefined, { signal })
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
}

async function readBundleInstallProgress(
  userDataPath: string,
  environmentId: string,
  operationId: string
): Promise<SkillBundleInstallProgress | null> {
  const response = await callRuntimeEnvironment(
    userDataPath,
    environmentId,
    'skills.getInstallProgress',
    { operationId },
    2_000
  )
  if (response.ok !== true || response.result === null) {
    return null
  }
  const parsed = SkillBundleInstallProgressSchema.safeParse(response.result)
  return parsed.success ? parsed.data : null
}

function isDirectDownloadUnavailable(
  response: RuntimeRpcResponse<unknown>,
  requireHttps: boolean
): boolean {
  const structured =
    response.ok === false ? SkillInstallFailureSchema.safeParse(response.error.data) : null
  if (response.ok === true) {
    return false
  }
  const codes = [
    response.error.code,
    response.error.message,
    ...(structured?.success === true ? [structured.data.code] : [])
  ]
  return (
    codes.includes(DIRECT_DOWNLOAD_FAILURE) ||
    (!requireHttps && codes.some((code) => DEVELOPMENT_DOWNLOAD_POLICY_FAILURES.has(code)))
  )
}

function remoteFailure(response: RuntimeRpcResponse<unknown>): Error {
  if (response.ok === true) {
    return new Error('skill-install-remote-response-invalid')
  }
  const failure = SkillInstallFailureSchema.safeParse(response.error.data)
  return failure.success
    ? new SkillInstallOperationError(failure.data)
    : new Error('skill-install-remote-failed')
}

function installRetryOptions(input: { signal?: AbortSignal }) {
  return {
    signal: input.signal,
    retryable: (error: unknown) =>
      !input.signal?.aborted &&
      isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))
  }
}

export async function installSkillOnRemoteRuntime(input: {
  userDataPath: string
  environmentId: string
  request: SkillInstallRequest
  requireHttps: boolean
  signal?: AbortSignal
}): Promise<SkillInstallResult> {
  const request = input.request
  if (request.ingress.kind !== 'download-grant') {
    throw new Error('skill-install-remote-ingress-invalid')
  }
  const grant = request.ingress
  const direct = await retrySkillTransferRpc({
    ...installRetryOptions(input),
    call: () => install(input.userDataPath, input.environmentId, request, input.signal)
  })
  if (!isDirectDownloadUnavailable(direct, input.requireHttps)) {
    if (direct.ok !== true) {
      throw remoteFailure(direct)
    }
    return SkillInstallResultSchema.parse(direct.result)
  }

  return retrySkillTransferRpc({
    ...installRetryOptions(input),
    call: async () => {
      const transfer = await transferSkillPackageToRuntime({
        userDataPath: input.userDataPath,
        environmentId: input.environmentId,
        transferId: request.operationId,
        package: request.package,
        grant,
        requireHttps: input.requireHttps,
        signal: input.signal
      })
      try {
        const staged = await install(
          input.userDataPath,
          input.environmentId,
          {
            ...request,
            ingress: { kind: 'staged-upload', uploadId: transfer.uploadId }
          },
          input.signal
        )
        if (staged.ok !== true) {
          throw remoteFailure(staged)
        }
        return SkillInstallResultSchema.parse(staged.result)
      } finally {
        await transfer.cleanup().catch(() => undefined)
      }
    }
  })
}

export async function installSkillBundleOnRemoteRuntime(input: {
  userDataPath: string
  environmentId: string
  request: SkillBundleInstallRequest
  requireHttps: boolean
  signal?: AbortSignal
  onProgress?: (progress: SkillBundleInstallProgress) => void
}): Promise<SkillBundleInstallResult> {
  const request = input.request
  if (request.ingress.kind !== 'download-grant') {
    throw new Error('skill-bundle-remote-ingress-invalid')
  }
  const stopProgress = input.onProgress
    ? startSkillInstallProgressPolling({
        read: () =>
          readBundleInstallProgress(input.userDataPath, input.environmentId, request.operationId),
        onProgress: input.onProgress
      })
    : null
  try {
    const grant = request.ingress
    const direct = await retrySkillTransferRpc({
      ...installRetryOptions(input),
      call: () => install(input.userDataPath, input.environmentId, request, input.signal)
    })
    if (!isDirectDownloadUnavailable(direct, input.requireHttps)) {
      if (direct.ok !== true) {
        throw remoteFailure(direct)
      }
      return SkillBundleInstallResultSchema.parse(direct.result)
    }
    return await retrySkillTransferRpc({
      ...installRetryOptions(input),
      call: async () => {
        const transfer = await transferSkillPackageToRuntime({
          userDataPath: input.userDataPath,
          environmentId: input.environmentId,
          transferId: request.operationId,
          package: request.package,
          grant,
          requireHttps: input.requireHttps,
          signal: input.signal
        })
        try {
          const staged = await install(
            input.userDataPath,
            input.environmentId,
            {
              ...request,
              ingress: { kind: 'staged-upload', uploadId: transfer.uploadId }
            },
            input.signal
          )
          if (staged.ok !== true) {
            throw remoteFailure(staged)
          }
          return SkillBundleInstallResultSchema.parse(staged.result)
        } finally {
          await transfer.cleanup().catch(() => undefined)
        }
      }
    })
  } finally {
    stopProgress?.()
  }
}
