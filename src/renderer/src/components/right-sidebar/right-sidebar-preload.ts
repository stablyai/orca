import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'

export const RightSidebar = lazyWithPreload(() => import('./RightSidebar'), {
  reloadKey: 'right-sidebar'
})
