import { notShared } from '../../../callers/rpc-method-share-decisions'

/** Every Perforce method acts on a workspace a teammate's caller scope can name; phones lack it. */
export const PERFORCE_METHOD_ACCESS = {
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } }
} as const
