import { isWindowsAbsolutePathLike } from '../../../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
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
  const wsl = parseWslUncPath(cwd)
  const windows = isWindowsAbsolutePathLike(cwd) && !wsl
  const tag = language.toLowerCase()
  const powershell = tag === 'pwsh' || tag === 'powershell' || tag === 'ps1'
  const env = { ORCA_CHAT_CODE: code, ORCA_CHAT_CWD: wsl?.linuxPath ?? cwd }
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
  // 실행 셸과 Orca의 대화형 셸에서 원문을 지우고, 기존 프롬프트와 경로 추적 훅을 유지한다.
  const run = `/bin/sh -c 'code=\${ORCA_CHAT_CODE:?}; dir=\${ORCA_CHAT_CWD:?}; unset ORCA_CHAT_CODE ORCA_CHAT_CWD; cd "$dir" && printf "%s\\n" "$code" && ${interpreter} ${args} "$code"'`
  const clear =
    'unset ORCA_CHAT_CODE ORCA_CHAT_CWD 2>/dev/null || eval "set -e ORCA_CHAT_CODE; set -e ORCA_CHAT_CWD"'
  return {
    env,
    ...(windows && { shell: WINDOWS_GIT_BASH_SHELL }),
    command: `${run} && eval '${clear}' || eval '${clear}; false'`
  }
}
