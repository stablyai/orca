// Orca's own words on a card, in each language Orca and Feishu/Lark share: Lark shows a reader theirs.
import { englishTranslate } from '../../shared/i18n/english-translate'
import { formatNativeChatDuration } from '../../shared/native-chat/transcript/turns/native-chat-duration'

/** `content` is for a client that reads no `i18n_content`. */
export type LarkCardText = { content: string; i18n_content?: Record<string, string> }

type Words = Record<
  | 'done'
  | 'failed'
  | 'stopped'
  | 'working'
  | 'stop'
  | 'took'
  | 'seconds'
  | 'minutesSeconds'
  | 'hoursMinutesSeconds',
  string
>

const ENGLISH: Words = {
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  working: 'Working…',
  stop: 'Stop',
  took: 'Took {{time}}',
  seconds: '{{seconds}}s',
  minutesSeconds: '{{minutes}}m {{seconds}}s',
  hoursMinutesSeconds: '{{hours}}h {{minutes}}m {{seconds}}s'
}

const TRADITIONAL_CHINESE: Words = {
  done: '已完成',
  failed: '失敗',
  stopped: '已停止',
  working: '處理中…',
  stop: '停止',
  took: '耗時 {{time}}',
  seconds: '{{seconds}} 秒',
  minutesSeconds: '{{minutes}} 分 {{seconds}} 秒',
  hoursMinutesSeconds: '{{hours}} 小時 {{minutes}} 分 {{seconds}} 秒'
}

// The same words as Orca's window (src/renderer/src/i18n/locales). Feishu/Lark has no Turkish.
const WORDS: Record<string, Words> = {
  en_us: ENGLISH,
  zh_cn: {
    done: '完成',
    failed: '失败',
    stopped: '已停止',
    working: '处理中…',
    stop: '停止',
    took: '用时 {{time}}',
    seconds: '{{seconds}} 秒',
    minutesSeconds: '{{minutes}} 分 {{seconds}} 秒',
    hoursMinutesSeconds: '{{hours}} 小时 {{minutes}} 分 {{seconds}} 秒'
  },
  zh_hk: TRADITIONAL_CHINESE,
  zh_tw: TRADITIONAL_CHINESE,
  ja_jp: {
    done: '完了',
    failed: '失敗',
    stopped: '停止',
    working: '処理中…',
    stop: '停止',
    took: '{{time}}かかりました',
    seconds: '{{seconds}}秒',
    minutesSeconds: '{{minutes}}分 {{seconds}}秒',
    hoursMinutesSeconds: '{{hours}}時間 {{minutes}}分 {{seconds}}秒'
  },
  ko_kr: {
    done: '완료',
    failed: '실패',
    stopped: '중지됨',
    working: '작업 중…',
    stop: '중지',
    took: '{{time}} 소요',
    seconds: '{{seconds}}초',
    minutesSeconds: '{{minutes}}분 {{seconds}}초',
    hoursMinutesSeconds: '{{hours}}시간 {{minutes}}분 {{seconds}}초'
  },
  es_es: {
    done: 'Completado',
    failed: 'Fallido',
    stopped: 'Detenido',
    working: 'Trabajando…',
    stop: 'Detener',
    took: 'Tardó {{time}}',
    seconds: '{{seconds}} s',
    minutesSeconds: '{{minutes}} min {{seconds}} s',
    hoursMinutesSeconds: '{{hours}} h {{minutes}} min {{seconds}} s'
  },
  fr_fr: {
    done: 'Terminé',
    failed: 'Échec',
    stopped: 'Arrêté',
    working: 'Fonctionnement…',
    stop: 'Arrêter',
    took: 'Durée : {{time}}',
    seconds: '{{seconds}} s',
    minutesSeconds: '{{minutes}} min {{seconds}} s',
    hoursMinutesSeconds: '{{hours}} h {{minutes}} min {{seconds}} s'
  },
  pt_br: {
    done: 'Concluído',
    failed: 'Falhou',
    stopped: 'Parado',
    working: 'Trabalhando…',
    stop: 'Parar',
    took: 'Levou {{time}}',
    seconds: '{{seconds}}s',
    minutesSeconds: '{{minutes}}m {{seconds}}s',
    hoursMinutesSeconds: '{{hours}}h {{minutes}}m {{seconds}}s'
  },
  ru_ru: {
    done: 'Готово',
    failed: 'Ошибка',
    stopped: 'Остановлен',
    working: 'Работает…',
    stop: 'Остановить',
    took: 'Заняло {{time}}',
    seconds: '{{seconds}} с',
    minutesSeconds: '{{minutes}} мин {{seconds}} с',
    hoursMinutesSeconds: '{{hours}} ч {{minutes}} мин {{seconds}} с'
  },
  de_de: {
    done: 'Erledigt',
    failed: 'Fehlgeschlagen',
    stopped: 'Gestoppt',
    working: 'Arbeitet…',
    stop: 'Stoppen',
    took: 'Dauerte {{time}}',
    seconds: '{{seconds}} Sek.',
    minutesSeconds: '{{minutes}} Min. {{seconds}} Sek.',
    hoursMinutesSeconds: '{{hours}} Std. {{minutes}} Min. {{seconds}} Sek.'
  }
}

/** The same line in every language. */
export function larkCardText(write: (words: Words) => string): LarkCardText {
  const lines = Object.entries(WORDS).map(([language, words]) => [language, write(words)])
  return { content: write(ENGLISH), i18n_content: Object.fromEntries(lines) }
}

export function larkTurnTime(words: Words, tookMs: number): string {
  // By the last part of the time's catalog key.
  const forms: Partial<Record<string, string>> = words
  return formatNativeChatDuration(
    Math.max(1, Math.round(tookMs / 1_000)),
    (key, fallback, values) =>
      englishTranslate(key, forms[key.split('.').at(-1) ?? ''] ?? fallback, values)
  )
}
