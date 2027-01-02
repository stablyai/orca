import { hostWindowEvent } from '../host-window-event'

const accountOrderChanged = hostWindowEvent('orca:provider-account-order-changed')

export const emitProviderAccountOrderChanged = accountOrderChanged.emit
export const onProviderAccountOrderChanged = accountOrderChanged.on
