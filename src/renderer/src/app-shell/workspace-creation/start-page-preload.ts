import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'

export const StartPage = lazyWithPreload(() => import('@/components/start-page/StartPage'), {
  reloadKey: 'page.start-page'
})
