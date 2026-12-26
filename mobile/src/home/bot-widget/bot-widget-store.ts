import type { BotWidgetSource } from './bot-widget-snapshot'

// Only iOS has the widget (bot-widget-store.ios.ts); Android and web keep nothing.
export function syncBotWidget(_source: BotWidgetSource, _relabel: string): void {}

export function forgetBotWidgetHost(_pairedHostId: string): void {}
