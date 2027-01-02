import { VimMode } from 'monaco-vim'
import { useAppStore } from '@/store'

type RegisterController = {
  unnamedRegister: { toString: () => string }
  pushText: (
    registerName: string | null | undefined,
    operator: string,
    text: string,
    linewise?: boolean,
    blockwise?: boolean
  ) => void
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: monaco-vim always sets this static API; its published types omit it.
const { Vim } = VimMode as unknown as {
  Vim: { getRegisterController: () => RegisterController }
}
const registers = Vim.getRegisterController()
// Taken from the prototype so a hot update replaces the hook below instead of wrapping it again.
const pushText: RegisterController['pushText'] =
  Object.getPrototypeOf(registers).pushText.bind(registers)

let pendingCopy = ''

function copyPending(): void {
  const text = pendingCopy
  pendingCopy = ''
  void window.api.ui.writeClipboardText(text).catch((error) => {
    console.error('Failed to copy Vim register to the clipboard', error)
  })
}

function copiesToClipboard(registerName: string | null | undefined, operator: string): boolean {
  if (registerName === '+' || registerName === '*') {
    return true
  }
  const scope = useAppStore.getState().settings?.vimClipboard ?? 'yank'
  const isUnnamed = !registerName || registerName === '"'
  if (operator === 'yank') {
    // `:yank` names register 0 explicitly.
    return scope !== 'off' && (isUnnamed || registerName === '0')
  }
  return scope === 'yank-and-delete' && isUnnamed
}

// Registers are shared by every editor, so one hook at module load covers them all.
registers.pushText = (registerName, operator, ...content) => {
  pushText(registerName, operator, ...content)
  if (!copiesToClipboard(registerName, operator)) {
    return
  }
  // The unnamed register holds the final text, including the newline added to linewise text.
  const text = registers.unnamedRegister.toString()
  if (!text) {
    return
  }
  // A repeated macro fills the register many times synchronously; only the last text should be written.
  if (!pendingCopy) {
    queueMicrotask(copyPending)
  }
  pendingCopy = text
}
