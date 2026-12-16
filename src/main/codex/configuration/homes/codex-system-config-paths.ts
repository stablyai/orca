import { join, win32 } from 'node:path'

export function codexSystemConfigPaths(): string[] {
  const files = ['config.toml', 'requirements.toml']
  return process.platform === 'win32'
    ? files.map((file) =>
        win32.join(process.env.ProgramData ?? 'C:\\ProgramData', 'OpenAI', 'Codex', file)
      )
    : [...files, 'managed_config.toml'].map((file) => join('/etc/codex', file))
}
