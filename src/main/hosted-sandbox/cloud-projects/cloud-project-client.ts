// HTTPS client for Cloud projects on the control plane (/v1/cloud-projects, behind CLOUD_PROJECTS).
// Same bearer and org-checked fetch as /v1/environments: a 401 stale_token re-mints once and retries
// there. A variable's value only ever travels in a PUT body; no response carries one back.
import type { z } from 'zod'
import {
  CLOUD_PROJECT_ID,
  CLOUD_PROJECT_VARIABLE_NAME,
  CloudProjectDeletedResponseSchema,
  CloudProjectDetailResponseSchema,
  CloudProjectListResponseSchema,
  CloudProjectResponseSchema,
  CloudProjectVariablesViewSchema,
  CloudProjectVariableWrittenSchema,
  type CloudProjectCreateInput,
  type CloudProjectDetailResponse,
  type CloudProjectListResponse,
  type CloudProjectUpdateInput,
  type CloudProjectVariablesView,
  type CloudProjectView
} from '../../../shared/hosted-sandbox/cloud-project-wire'
import type { OrcaCloudVariableTarget } from '../../../shared/hosted-sandbox/cloud-project-api'
import {
  errorFromResponse,
  HostedEnvironmentRequestError,
  parseBaseUrl,
  readJson,
  transportError
} from '../environments/hosted-environment-http'

export type CloudProjectClient = {
  list(signal?: AbortSignal): Promise<CloudProjectListResponse>
  get(id: string, signal?: AbortSignal): Promise<CloudProjectDetailResponse>
  create(input: CloudProjectCreateInput, signal?: AbortSignal): Promise<CloudProjectView>
  update(
    id: string,
    patch: CloudProjectUpdateInput,
    signal?: AbortSignal
  ): Promise<CloudProjectView>
  /** With `sandboxId`, also that workspace's own (thread) values; 404 when it isn't the caller's
   *  unshared workspace of this project. */
  variables(
    id: string,
    options?: { sandboxId?: string; signal?: AbortSignal }
  ): Promise<CloudProjectVariablesView>
  /** Project scope (shared by the project's workspaces and builds) unless `target` names another. */
  putVariable(
    id: string,
    name: string,
    value: string,
    target?: OrcaCloudVariableTarget,
    signal?: AbortSignal
  ): Promise<void>
  deleteVariable(
    id: string,
    name: string,
    target?: OrcaCloudVariableTarget,
    signal?: AbortSignal
  ): Promise<void>
}

type CloudProjectClientOptions = {
  baseUrl: string
  getAccessToken: (signal?: AbortSignal) => Promise<string>
  fetch?: (input: URL, init: RequestInit) => Promise<Response>
  timeoutMs?: number
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'

export function createCloudProjectClient(options: CloudProjectClientOptions): CloudProjectClient {
  const base = parseBaseUrl(options.baseUrl)
  const doFetch = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? 60_000

  async function call<T>(
    method: Method,
    path: string,
    schema: z.ZodType<T>,
    init: { body?: unknown; signal?: AbortSignal } = {}
  ): Promise<T> {
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
    let response: Response
    let payload: unknown
    try {
      const token = await options.getAccessToken(signal)
      response = await doFetch(new URL(path, base), {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' })
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        // Why: a redirect could forward the bearer token to another origin.
        redirect: 'manual',
        signal
      })
      payload = await readJson(response)
    } catch (error) {
      throw transportError(error, init.signal, timeout)
    }
    if (!response.ok) {
      throw errorFromResponse(response.status, payload)
    }
    const parsed = schema.safeParse(payload)
    if (!parsed.success) {
      throw new HostedEnvironmentRequestError(
        'invalid_response',
        null,
        'Orca Cloud returned an unexpected response.',
        response.status
      )
    }
    return parsed.data
  }

  return {
    list: (signal) => call('GET', 'v1/cloud-projects', CloudProjectListResponseSchema, { signal }),
    get: (id, signal) => call('GET', projectPath(id), CloudProjectDetailResponseSchema, { signal }),
    create: async (input, signal) =>
      (await call('POST', 'v1/cloud-projects', CloudProjectResponseSchema, { body: input, signal }))
        .project,
    update: async (id, patch, signal) =>
      (await call('PATCH', projectPath(id), CloudProjectResponseSchema, { body: patch, signal }))
        .project,
    variables: (id, options) =>
      call('GET', variablesPath(id, options?.sandboxId), CloudProjectVariablesViewSchema, {
        signal: options?.signal
      }),
    putVariable: async (id, name, value, target, signal) => {
      await call('PUT', variablePath(id, name, target), CloudProjectVariableWrittenSchema, {
        body: { value },
        signal
      })
    },
    deleteVariable: async (id, name, target, signal) => {
      await call('DELETE', variablePath(id, name, target), CloudProjectDeletedResponseSchema, {
        signal
      })
    }
  }
}

function projectPath(id: string, suffix = ''): string {
  if (!CLOUD_PROJECT_ID.test(id)) {
    throw new HostedEnvironmentRequestError('invalid_request', 'project_id', 'Invalid project id.')
  }
  return `v1/cloud-projects/${id}${suffix}`
}

const SANDBOX_ID = /^sbx_[0-9a-f]{24}$/

function variablesPath(id: string, sandboxId?: string): string {
  if (sandboxId === undefined) {
    return projectPath(id, '/variables')
  }
  if (!SANDBOX_ID.test(sandboxId)) {
    throw new HostedEnvironmentRequestError('invalid_request', 'sandbox_id', 'Invalid workspace.')
  }
  return projectPath(id, `/variables?sandbox=${sandboxId}`)
}

export function variablePath(id: string, name: string, target?: OrcaCloudVariableTarget): string {
  if (!CLOUD_PROJECT_VARIABLE_NAME.test(name)) {
    throw new HostedEnvironmentRequestError('invalid_request', 'invalid_name', 'Invalid name.')
  }
  const scope = target?.scope ?? 'project'
  if (scope !== 'thread') {
    return projectPath(id, `/variables/${name}?scope=${scope}`)
  }
  // One workspace's value: the control plane checks the caller owns that workspace of this project.
  if (!target?.sandboxId || !SANDBOX_ID.test(target.sandboxId)) {
    throw new HostedEnvironmentRequestError('invalid_request', 'sandbox_id', 'Invalid workspace.')
  }
  return projectPath(id, `/variables/${name}?scope=thread&sandbox=${target.sandboxId}`)
}
