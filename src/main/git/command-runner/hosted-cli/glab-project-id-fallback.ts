import { parseGlabApiResponse, parseGlabJsonList } from '../../../gitlab/requests/glab-api-response'
import { extractExecError } from '../process-capture/exec-error'
import type { GlabExecOptions } from './glab-exec-file'

const PROJECT_SEARCH_PAGE_SIZE = 100
const PROJECT_SEARCH_MAX_PAGES = 5
const PROJECT_FALLBACK_TIMEOUT_MS = 10_000

type GlabRead = (
  args: string[],
  options: GlabExecOptions
) => Promise<{ stdout: string; stderr: string }>

type NamespacedProjectRead = {
  endpointIndex: number
  encodedPath: string
  path: string
  hostnameArgs: string[]
}

function namespacedProjectRead(args: string[]): NamespacedProjectRead | undefined {
  if (args[0] !== 'api') {
    return undefined
  }
  let endpointIndex = -1
  const hostnameArgs: string[] = []
  for (let index = 1; index < args.length; index++) {
    const arg = args[index]
    if (arg === '-i' || arg === '--include') {
      continue
    }
    if (arg === '--hostname' && args[index + 1]) {
      hostnameArgs.push(arg, args[++index])
      continue
    }
    if (arg.startsWith('--hostname=')) {
      hostnameArgs.push(arg)
      continue
    }
    if ((arg === '-X' || arg === '--method') && args[index + 1]?.toUpperCase() === 'GET') {
      index++
      continue
    }
    if (arg.toUpperCase() === '--METHOD=GET') {
      continue
    }
    // Unknown flags may supply a body or change the method; only plain API reads can be replayed.
    if (arg.startsWith('-') || endpointIndex !== -1 || !/^\/?projects\//.test(arg)) {
      return undefined
    }
    endpointIndex = index
  }
  if (endpointIndex === -1) {
    return undefined
  }
  const encodedPath = /^\/?projects\/([^/?]+)/.exec(args[endpointIndex])?.[1]
  if (!encodedPath || !/%2f/i.test(encodedPath)) {
    return undefined
  }
  try {
    const projectPath = decodeURIComponent(encodedPath)
    if (projectPath.split('/').some((part) => part.length === 0)) {
      return undefined
    }
    return { endpointIndex, encodedPath, path: projectPath, hostnameArgs }
  } catch {
    return undefined
  }
}

async function findNumericProjectId(
  project: NamespacedProjectRead,
  run: GlabRead,
  options: GlabExecOptions
): Promise<number | undefined> {
  const search = encodeURIComponent(project.path.slice(project.path.lastIndexOf('/') + 1))
  for (let page = 1; page <= PROJECT_SEARCH_MAX_PAGES; page++) {
    options.signal?.throwIfAborted()
    const { stdout } = await run(
      [
        'api',
        '-i',
        ...project.hostnameArgs,
        `projects?search=${search}&simple=true&per_page=${PROJECT_SEARCH_PAGE_SIZE}&page=${page}`
      ],
      options
    )
    const { body, headers } = parseGlabApiResponse(stdout)
    const candidates = parseGlabJsonList<unknown>(body)
    for (const candidate of candidates) {
      if (
        candidate !== null &&
        typeof candidate === 'object' &&
        'path_with_namespace' in candidate &&
        candidate.path_with_namespace === project.path &&
        'id' in candidate &&
        typeof candidate.id === 'number' &&
        Number.isSafeInteger(candidate.id) &&
        candidate.id > 0
      ) {
        return candidate.id
      }
    }
    const nextPage = headers['x-next-page']
    if (
      nextPage !== undefined
        ? nextPage !== String(page + 1)
        : candidates.length < PROJECT_SEARCH_PAGE_SIZE
    ) {
      return undefined
    }
  }
  return undefined
}

function isNotFoundError(error: unknown): boolean {
  const { stderr, stdout } = extractExecError(error)
  const status =
    /\(HTTP (\d{3})\)\s*$/.exec(stderr)?.[1] ??
    /^HTTP\/\d(?:\.\d)?\s+(\d{3})(?:\s|$)/.exec(stdout)?.[1]
  return status === '404'
}

export async function retryGlabProjectReadById(
  args: string[],
  options: GlabExecOptions,
  originalError: unknown,
  run: GlabRead
): Promise<{ stdout: string; stderr: string }> {
  const project = namespacedProjectRead(args)
  if (options.idempotent === false || !project || !isNotFoundError(originalError)) {
    throw originalError
  }
  options.signal?.throwIfAborted()
  const controller = new AbortController()
  const timeout = Math.min(
    PROJECT_FALLBACK_TIMEOUT_MS,
    options.timeout && options.timeout > 0 ? options.timeout : PROJECT_FALLBACK_TIMEOUT_MS
  )
  const timer = setTimeout(() => controller.abort(), timeout)
  timer.unref()
  const fallbackOptions: GlabExecOptions = {
    ...options,
    timeout,
    signal: options.signal
      ? AbortSignal.any([options.signal, controller.signal])
      : controller.signal
  }
  try {
    let projectId: number | undefined
    try {
      // Resolve afresh: a cached ID can outlive a project rename or a changed host/account.
      projectId = await findNumericProjectId(project, run, fallbackOptions)
    } catch {
      options.signal?.throwIfAborted()
      throw originalError
    }
    if (projectId === undefined) {
      throw originalError
    }
    fallbackOptions.signal?.throwIfAborted()
    const retryArgs = [...args]
    retryArgs[project.endpointIndex] = retryArgs[project.endpointIndex].replace(
      `projects/${project.encodedPath}`,
      `projects/${projectId}`
    )
    return await run(retryArgs, fallbackOptions)
  } finally {
    clearTimeout(timer)
  }
}
