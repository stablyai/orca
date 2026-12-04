import { join } from 'node:path'
import { findProjectToolBinary, findProjectToolConfig, projectToolDirectories } from './projectTool'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'

const OXFMT_CONFIGS = ['.oxfmtrc.json', '.oxfmtrc.jsonc']
const PRETTIER_CONFIGS = [
  '.prettierrc',
  ...['json', 'json5', 'yaml', 'yml', 'toml', 'js', 'cjs', 'mjs', 'ts', 'cts', 'mts'].map(
    (extension) => `.prettierrc.${extension}`
  ),
  ...['js', 'cjs', 'mjs', 'ts', 'cts', 'mts'].map((extension) => `prettier.config.${extension}`)
]

type FormatterInvocation = { program: string; args: string[] }

async function hasPrettierPackageConfig(directory: string): Promise<boolean> {
  try {
    const { buffer } = await readNodeFileWithinLimit(join(directory, 'package.json'), 1024 * 1024, {
      regularFileOnly: true
    })
    const manifest: unknown = JSON.parse(buffer.toString('utf8'))
    return Boolean(manifest && typeof manifest === 'object' && 'prettier' in manifest)
  } catch {
    return false
  }
}

export async function detectProjectFormatter(
  root: string,
  filePath: string
): Promise<FormatterInvocation | undefined> {
  const directories = projectToolDirectories(root, filePath)
  for (const directory of directories) {
    const [oxfmtConfig, prettierConfig] = await Promise.all([
      findProjectToolConfig(directory, OXFMT_CONFIGS),
      findProjectToolConfig(directory, PRETTIER_CONFIGS)
    ])
    if (oxfmtConfig) {
      const program = await findProjectToolBinary('oxfmt', directories)
      if (program) {
        return { program, args: ['--config', oxfmtConfig, '--stdin-filepath', filePath] }
      }
    }
    if (prettierConfig || (await hasPrettierPackageConfig(directory))) {
      const program = await findProjectToolBinary('prettier', directories)
      if (program) {
        return { program, args: ['--stdin-filepath', filePath] }
      }
    }
  }
  return undefined
}
