import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { useRef, useState, type RefObject } from 'react'
import { Keyboard } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { emulatorErrorText } from '@/lib/simulator/launch/emulator-error-copy'
import { emulatorHostTarget } from '@/lib/simulator/runtime/emulator-host-control'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { EMULATOR_KEYBOARD_CONTROLS_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/emulator-runtime-capabilities'

const KEYBOARD_TIMEOUT_MS = 45_000

/** Typing into the screen, owned by the device frame and shown in the toolbar's menu. */
export type EmulatorKeyboardCapture = { active: boolean; start: () => void }

export type EmulatorKeyboardControls = {
  worktreeId: string
  deviceId: string | undefined
  /** A ref: the menu reads it as it opens, and the toolbar need not render on every focus change. */
  captureRef: RefObject<EmulatorKeyboardCapture | null>
  onSendEscape: () => void
}

type EmulatorKeyboardSubmenuProps = {
  isAndroid: boolean
  controls: EmulatorKeyboardControls
  /** Whether closing the menu gives typing back to the screen; opening it took the focus. */
  capture: boolean
  onCaptureChange: (capture: boolean) => void
}

type KeyboardAction = 'status' | 'toggle-software' | 'connect-hardware' | 'disconnect-hardware'

export function EmulatorKeyboardSubmenu({
  isAndroid,
  controls: { worktreeId, deviceId, onSendEscape },
  capture,
  onCaptureChange
}: EmulatorKeyboardSubmenuProps) {
  const t = useTranslate()
  const requestRef = useRef(0)
  const [hardware, setHardware] = useState<{ loading: boolean; connected: boolean | null }>({
    loading: false,
    connected: null
  })

  const run = async (action: KeyboardAction): Promise<void> => {
    const request = action === 'toggle-software' ? requestRef.current : ++requestRef.current
    if (action !== 'toggle-software') {
      setHardware({ loading: true, connected: null })
    }
    let connected: boolean | null = null
    try {
      const target = await emulatorHostTarget(worktreeId, EMULATOR_KEYBOARD_CONTROLS_CAPABILITY)
      const result = await callRuntimeRpc<RpcResultByMethod['emulator.keyboard']>(
        target,
        'emulator.keyboard',
        { action, device: deviceId, worktree: worktreeId } satisfies RpcSendParamsExcept<
          'emulator.keyboard',
          'device'
        >,
        { timeoutMs: KEYBOARD_TIMEOUT_MS }
      )
      connected = result.hardwareKeyboard
    } catch (error) {
      toast.error(
        emulatorErrorText(
          error,
          t('emulator.keyboard.failed', "Couldn't change the simulator's keyboard.")
        )
      )
    }
    if (action !== 'toggle-software' && request === requestRef.current) {
      setHardware({ loading: false, connected })
    }
  }

  return (
    <DropdownMenuSub
      onOpenChange={(open) => {
        if (open && !isAndroid) {
          void run('status')
        }
      }}
    >
      <DropdownMenuSubTrigger>
        <Keyboard />
        {t('emulator.keyboard.menu', 'Keyboard')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {isAndroid ? (
          <DropdownMenuItem inset onSelect={onSendEscape}>
            {t('emulator.keyboard.sendEscape', 'Send Escape')}
          </DropdownMenuItem>
        ) : (
          <>
            <DropdownMenuItem inset onSelect={() => void run('toggle-software')}>
              {t('emulator.keyboard.toggleSoftware', 'Toggle software keyboard')}
            </DropdownMenuItem>
            <DropdownMenuCheckboxItem
              checked={hardware.connected ?? 'indeterminate'}
              disabled={hardware.loading}
              onCheckedChange={(checked) =>
                void run(checked === true ? 'connect-hardware' : 'disconnect-hardware')
              }
            >
              {t('emulator.keyboard.simulateHardware', 'Simulate hardware keyboard')}
            </DropdownMenuCheckboxItem>
          </>
        )}
        <DropdownMenuCheckboxItem
          checked={capture}
          onCheckedChange={(checked) => onCaptureChange(checked === true)}
        >
          {t('emulator.keyboard.capture', 'Keyboard capture')}
        </DropdownMenuCheckboxItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
