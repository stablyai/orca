// Omit maxTouchPoints when disabling: Chromium rejects 0 even then (#22749).
const TOUCH_EMULATION_DISABLED = { enabled: false } as const
const TOUCH_EMULATION_MOBILE = { enabled: true, maxTouchPoints: 5 } as const
const EMIT_TOUCH_FOR_MOUSE_DISABLED = { enabled: false } as const
const EMIT_TOUCH_FOR_MOUSE_MOBILE = { enabled: true, configuration: 'mobile' } as const

export function touchEmulationParams(mobile: boolean) {
  return mobile ? TOUCH_EMULATION_MOBILE : TOUCH_EMULATION_DISABLED
}

export function emitTouchEventsForMouseParams(mobile: boolean) {
  return mobile ? EMIT_TOUCH_FOR_MOUSE_MOBILE : EMIT_TOUCH_FOR_MOUSE_DISABLED
}

export async function sendTouchEmulation<T>(
  target: T,
  mobile: boolean,
  send: (target: T, method: string, params: Record<string, unknown>) => Promise<unknown>
): Promise<void> {
  await send(target, 'Emulation.setTouchEmulationEnabled', touchEmulationParams(mobile))
  try {
    await send(
      target,
      'Emulation.setEmitTouchEventsForMouse',
      emitTouchEventsForMouseParams(mobile)
    )
  } catch (error) {
    if (mobile) {
      await send(target, 'Emulation.setTouchEmulationEnabled', TOUCH_EMULATION_DISABLED).catch(
        () => {}
      )
    }
    throw error
  }
}

export async function applyViewportTouchSettings(
  mobile: boolean,
  run: (
    kind: 'touch' | 'mouse',
    name: string,
    method: string,
    params: Record<string, unknown>
  ) => Promise<boolean>
): Promise<{ touchApplied: boolean; mouseApplied: boolean }> {
  const touchApplied = await run(
    'touch',
    'touch emulation',
    'Emulation.setTouchEmulationEnabled',
    touchEmulationParams(mobile)
  )
  const mouseApplied = await run(
    'mouse',
    'mouse touch emulation',
    'Emulation.setEmitTouchEventsForMouse',
    emitTouchEventsForMouseParams(mobile)
  )
  return { touchApplied, mouseApplied }
}
