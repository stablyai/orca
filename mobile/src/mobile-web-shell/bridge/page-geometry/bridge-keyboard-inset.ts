import * as z from 'zod'
import { BRIDGE_MAX_SAFE_AREA_INSET } from './bridge-safe-area-insets'

// Publish native keyboard height in page px (iOS from window bottom, Android above bars); the shell overlays IME so the page cannot measure it itself.
export const BridgeKeyboardInsetSchema = z.number().finite().min(0).max(BRIDGE_MAX_SAFE_AREA_INSET)

// Sent by apps that report the inset as the keyboard starts to move: how long it takes to get there.
export const BridgeKeyboardMotionMsSchema = z.number().finite().min(0).max(1000)
