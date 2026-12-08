import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import type { CommandHandler } from '../dispatch/dispatch'
import { getDefaultUserDataPath } from '../runtime/profile/metadata'
import { finishRun, startRun, workspacePath } from './run'

function runDirectory(flags: Map<string, string | boolean>) {
  rejectRemoteSelectionFlags(flags, 'Colab runs. Use the terminal on the host with the workspace.')
  if (flags.has('json')) {
    throw new Error('Colab commands stream terminal output and do not support --json.')
  }
  return path.join(getDefaultUserDataPath(), 'colab-runs')
}

const run: CommandHandler = async ({ cwd, flags }) => {
  const directory = runDirectory(flags)
  if (!process.stdin.isTTY) {
    throw new Error(
      'Run this command in a workspace terminal to select files and confirm the Google account.'
    )
  }
  const root = await realpath(cwd)
  const selection = getOptionalStringFlag(flags, 'selection')
  const chosen = selection
    ? Buffer.from(selection, 'base64url').toString('utf8')
    : getOptionalStringFlag(flags, 'file')
  const prompts = createInterface({ input: process.stdin, output: process.stdout })
  const ask = async (label: string) => (await prompts.question(`${label} `)).trim()
  async function paths(label: string) {
    const values: string[] = []
    console.log(`${label} Enter one relative path per line, then press Enter on an empty line.`)
    for (;;) {
      const value = await ask('>')
      if (!value) {
        return values
      }
      values.push(workspacePath(value))
    }
  }
  try {
    const gcloud =
      process.env.CLOUDSDK_CONFIG ||
      (process.platform === 'win32'
        ? path.join(process.env.APPDATA || homedir(), 'gcloud')
        : path.join(homedir(), '.config', 'gcloud'))
    const defaultADC =
      process.env.GOOGLE_APPLICATION_CREDENTIALS ||
      path.join(gcloud, 'application_default_credentials.json')
    const credentials = await realpath(
      (await ask(`Google user ADC file [${defaultADC}]:`)) || defaultADC
    )
    const entry = workspacePath(chosen || (await ask('Training script or notebook:')))
    const evaluate = await ask('Evaluation script or notebook (optional):')
    const scripts = [entry, ...(evaluate ? [workspacePath(evaluate)] : [])]
    if (scripts.some((s) => !/\.(py|ipynb)$/.test(s))) {
      throw new Error('Select a .py or .ipynb file.')
    }
    const gpu = await ask('Accelerator [CPU] or GPU model (e.g. T4):')
    const uploads = await paths('Files to upload.')
    const requirements = await ask('Python requirements file (optional):')
    const outputs = await paths('Files to download from /content.')
    await startRun(
      directory,
      credentials,
      {
        root,
        scripts,
        uploads,
        requirements,
        outputs,
        gpu: gpu.toUpperCase() === 'CPU' ? '' : gpu.toUpperCase()
      },
      async (email) => {
        console.log(`Run ${scripts.join(' then ')} as ${email} on ${gpu || 'CPU'}.`)
        return (await ask('Start this Colab runtime? [y/N]')).toLowerCase() === 'y'
      }
    )
  } finally {
    prompts.close()
  }
}

export const COLAB_HANDLERS: Record<string, CommandHandler> = {
  'colab run': run,
  'colab recover': async ({ flags }) =>
    finishRun(runDirectory(flags), getRequiredStringFlag(flags, 'id'), true),
  'colab stop': async ({ flags }) =>
    finishRun(runDirectory(flags), getRequiredStringFlag(flags, 'id'), false)
}
