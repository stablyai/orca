import { isWindowsAbsolutePathLike } from '../../../../../../shared/file-access/cross-platform-path'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import { WINDOWS_GIT_BASH_SHELL } from '../../../../../../shared/shell/launch/windows-terminal-shell'

export type ChatShellCommand = {
  command: string
  shell?: string
  env: { ORCA_CHAT_CODE: string; ORCA_CHAT_CWD: string }
}

export function chatShellCommand(
  language: string,
  text: string,
  cwd: string
): ChatShellCommand | null {
  const code = text.replaceAll('\r\n', '\n').replace(/\n$/, '')
  if (!code.trim() || /\p{Cc}/u.test(code.replace(/[\t\n]/g, ''))) {
    return null
  }
  const windows = isWindowsAbsolutePathLike(cwd) && !isWslUncPath(cwd)
  const tag = language.toLowerCase()
  const powershell = tag === 'pwsh' || tag === 'powershell' || tag === 'ps1'
  const env = { ORCA_CHAT_CODE: code, ORCA_CHAT_CWD: cwd }
  // 원문은 셸 입력과 분리해서 넘긴다. 호스트가 대체 셸을 띄워도 그 셸이 원문을 해석하지 않는다.
  if (windows && (powershell || tag === 'shell')) {
    const steps = [
      '$orcaChatSource = $env:ORCA_CHAT_CODE',
      '$orcaChatDirectory = $env:ORCA_CHAT_CWD',
      'Remove-Item Env:ORCA_CHAT_CODE, Env:ORCA_CHAT_CWD'
    ]
    if (tag === 'pwsh') {
      steps.push('if ($PSVersionTable.PSEdition -ne "Core") { throw "pwsh is required" }')
    }
    steps.push(
      'Set-Location -LiteralPath $orcaChatDirectory -ErrorAction Stop',
      'Write-Host $orcaChatSource',
      '. ([scriptblock]::Create($orcaChatSource))'
    )
    return {
      shell: tag === 'pwsh' ? 'pwsh.exe' : 'powershell.exe',
      env,
      command: `& { ${steps.join('; ')} }`
    }
  }
  const interpreter = powershell ? 'pwsh' : tag === 'shell' ? 'sh' : tag
  if (!['bash', 'sh', 'zsh', 'pwsh'].includes(interpreter) || (windows && tag === 'zsh')) {
    return null
  }
  const args = powershell ? '-NoProfile -Command' : '-c'
  // 원문과 경로를 지운 환경으로 명령을 실행한 뒤 프롬프트를 연다.
  return {
    env,
    ...(windows && { shell: WINDOWS_GIT_BASH_SHELL }),
    command: `exec /bin/sh -c 'code=$ORCA_CHAT_CODE; dir=$ORCA_CHAT_CWD; unset ORCA_CHAT_CODE ORCA_CHAT_CWD; if cd "$dir"; then printf "%s\\n" "$code"; ${interpreter} ${args} "$code"; fi; exec "\${SHELL:-/bin/sh}" -i'`
  }
}
