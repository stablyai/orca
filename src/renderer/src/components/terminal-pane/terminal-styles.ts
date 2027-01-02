// Keep xterm.css before Orca's overrides so viewport transparency, scrollbar, and IME rules always win regardless of chunk load order.
import '@xterm/xterm/css/xterm.css'
import './terminal-xterm-overrides.css'
