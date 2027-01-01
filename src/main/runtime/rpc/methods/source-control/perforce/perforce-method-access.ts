import { notShared } from '../../../callers/rpc-method-share-decisions'

/** Every Perforce method acts on a workspace a teammate's caller scope can name; phones lack it.
 *  A team Member may not: each runs p4 on the host's computer. */
export const PERFORCE_METHOD_ACCESS = {
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } }
} as const
