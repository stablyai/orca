// This window's id on every main it draws from: an empty split group it makes shows to it alone until
// its first tab, as when the window held it. A reload is a new window, which today drops the group too.
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

export const LAYOUT_CLIENT_VIEW = createNonSecureContextUuid()
