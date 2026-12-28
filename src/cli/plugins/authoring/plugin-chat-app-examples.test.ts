import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript-api'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const EXAMPLES = join(__dirname, '__fixtures__', 'chat-app-examples')
let root: string

beforeEach(async () => {
  vi.resetModules()
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-chat-app-example-')))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

/** Type errors of an example in a folder set up the way `orca plugin types` leaves it. */
async function typeErrors(example: string, edit = (text: string) => text): Promise<string[]> {
  const { writePluginTypeFiles } = await import('./plugin-type-files.js')
  const folder = join(root, example)
  await mkdir(folder)
  await writePluginTypeFiles(folder)
  for (const file of ['main.ts', 'chat-library.ts']) {
    const text = await readFile(join(EXAMPLES, example, `${file}.txt`), 'utf8')
    await writeFile(join(folder, file), file === 'main.ts' ? edit(text) : text)
  }
  const config = ts.parseJsonConfigFileContent(
    { extends: './.orca/types/tsconfig.json', include: ['*.ts'] },
    ts.sys,
    folder
  )
  const program = ts.createProgram(config.fileNames, config.options)
  return ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
}

it('compiles the simple and the full chat app plugin against the shipped types', async () => {
  vi.stubEnv('ORCA_CHAT_APP_PLUGINS', '1')
  expect(await typeErrors('simple')).toEqual([])
  expect(await typeErrors('full')).toEqual([])
}, 60_000)

it('gives plugins no chat types while chat apps are switched off', async () => {
  vi.stubEnv('ORCA_CHAT_APP_PLUGINS', '')
  expect((await typeErrors('simple')).join('\n')).toContain("Property 'chat' does not exist")
}, 60_000)
