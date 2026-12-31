import type { ComponentType } from 'react'
import { Modal, type ModalProps } from 'react-native'

export type RouteModalProps = ModalProps & {
  /** False on a page lets a field outside take the focus while the Modal is still leaving. */
  trapsFocus?: boolean
}

export const RouteModal: ComponentType<RouteModalProps> = Modal
