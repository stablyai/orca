import { runProcess } from '@orca/process-host'
import {
  resolveExecutableCommandAsync,
  withCliRuntimeOnPathAsync
} from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  normalizeWecomConfig,
  parseWecomTaskPage,
  wecomDocumentId,
  type WecomApi
} from '../../shared/wecom/wecom-smartsheet'

export async function wecomStatus(): Promise<{ authorized: boolean }> {
  const program = await resolveExecutableCommandAsync('wecom-cli')
  if (!program) {
    return { authorized: false }
  }
  try {
    const result = await runProcess({
      program,
      env: await withCliRuntimeOnPathAsync(program, process.env),
      args: ['auth', 'show', '--status'],
      timeoutMs: 10_000,
      maxOutputBytes: 4096
    })
    return {
      authorized: result.code === 0 && !result.timedOut && result.stdout.trim() === 'authorized'
    }
  } catch {
    return { authorized: false }
  }
}

export const listWecomTasks: WecomApi['listTasks'] = async (args) => {
  const config = normalizeWecomConfig(args?.config)
  const cursor = args?.cursor
  if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 4096)) {
    throw new Error('Invalid WeCom pagination cursor.')
  }
  const program = await resolveExecutableCommandAsync('wecom-cli')
  if (!program) {
    throw new Error('Install @wecom/cli and run wecom-cli auth init in a terminal, then retry.')
  }
  const auth = await runProcess({
    program,
    env: await withCliRuntimeOnPathAsync(program, process.env),
    args: ['auth', 'show', '--status'],
    timeoutMs: 10_000,
    maxOutputBytes: 4096
  })
  if (auth.code !== 0 || auth.stdout.trim() !== 'authorized') {
    throw new Error('Authorize WeCom with wecom-cli auth init in a terminal, then retry.')
  }
  const fieldTitles = [
    ...new Set(
      [config.titleField, config.statusField, config.assigneeField, config.descriptionField].filter(
        Boolean
      )
    )
  ]
  const result = await runProcess({
    program,
    env: await withCliRuntimeOnPathAsync(program, process.env),
    args: [
      'smartsheet',
      'records',
      'list',
      '--json',
      JSON.stringify({
        docid: wecomDocumentId(config.url),
        sheet_title: config.sheetTitle,
        field_titles: fieldTitles,
        limit: 100,
        ...(cursor ? { cursor } : {})
      })
    ],
    timeoutMs: 30_000,
    maxOutputBytes: 2 * 1024 * 1024,
    killOnOutputLimit: true
  })
  if (result.timedOut) {
    throw new Error('WeCom timed out. Retry loading tasks.')
  }
  if (result.outputTruncated) {
    throw new Error('WeCom response is too large. Use shorter task descriptions.')
  }
  if (result.code !== 0) {
    throw new Error('Unable to read the smart sheet. Check WeCom authorization and sheet access.')
  }
  let response: unknown
  try {
    response = JSON.parse(result.stdout)
  } catch {
    throw new Error('WeCom did not return JSON. Update @wecom/cli and retry.')
  }
  return parseWecomTaskPage(response, config)
}
