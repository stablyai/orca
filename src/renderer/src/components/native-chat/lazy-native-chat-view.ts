import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'

export const NativeChatView = lazyWithPreload(() => import('./NativeChatView'))
