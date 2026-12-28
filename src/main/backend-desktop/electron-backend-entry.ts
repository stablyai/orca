import { net } from 'electron'
import { setDesktopRequest } from '../backend/backend-entry'

// Only this entry can import Electron. The core never receives the session or a cookie-capable client.
setDesktopRequest((options) =>
  net.request({
    ...(typeof options === 'string' ? { url: options } : options),
    credentials: 'omit',
    cache: 'no-store'
  })
)
