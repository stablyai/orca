import type { Translate } from '@/i18n/use-translate'
import {
  BOT_CREATE_OFFER_COPY,
  type BotCreateOfferSay
} from '../../../../shared/bots/bot-create-offer-view'
import type { BotCardCopyValues } from '../../../../shared/native-chat/bot-cards/bot-card-copy'

const COPY = BOT_CREATE_OFFER_COPY

const PIECES: Record<keyof typeof COPY, (t: Translate, values?: BotCardCopyValues) => string> = {
  takesOverOne: (t) => t('components.native-chat.botCreateOffer.takesOverOne', COPY.takesOverOne),
  takesOverMany: (t, values) =>
    t('components.native-chat.botCreateOffer.takesOverMany', COPY.takesOverMany, values),
  created: (t) => t('components.native-chat.botCreateOffer.created', COPY.created),
  createdAskedOne: (t) =>
    t('components.native-chat.botCreateOffer.createdAskedOne', COPY.createdAskedOne),
  createdAskedMany: (t, values) =>
    t('components.native-chat.botCreateOffer.createdAskedMany', COPY.createdAskedMany, values),
  createdTookOverSome: (t, values) =>
    t(
      'components.native-chat.botCreateOffer.createdTookOverSome',
      COPY.createdTookOverSome,
      values
    ),
  createdTookOverOne: (t) =>
    t('components.native-chat.botCreateOffer.createdTookOverOne', COPY.createdTookOverOne),
  createdTookOverMany: (t, values) =>
    t(
      'components.native-chat.botCreateOffer.createdTookOverMany',
      COPY.createdTookOverMany,
      values
    ),
  askedOne: (t) => t('components.native-chat.botCreateOffer.askedOne', COPY.askedOne),
  askedMany: (t, values) =>
    t('components.native-chat.botCreateOffer.askedMany', COPY.askedMany, values),
  tookOverSome: (t, values) =>
    t('components.native-chat.botCreateOffer.tookOverSome', COPY.tookOverSome, values),
  tookOverOne: (t) => t('components.native-chat.botCreateOffer.tookOverOne', COPY.tookOverOne),
  tookOverMany: (t, values) =>
    t('components.native-chat.botCreateOffer.tookOverMany', COPY.tookOverMany, values),
  deleted: (t) => t('components.native-chat.botCreateOffer.deleted', COPY.deleted),
  nameTaken: (t, values) =>
    t('components.native-chat.botCreateOffer.nameTaken', COPY.nameTaken, values),
  rename: (t) => t('components.native-chat.botCreateOffer.rename', COPY.rename),
  edit: (t) => t('components.native-chat.botCreateOffer.edit', COPY.edit),
  create: (t) => t('components.native-chat.botCreateOffer.create', COPY.create),
  open: (t) => t('components.native-chat.botCreateOffer.open', COPY.open),
  openBot: (t, values) => t('components.native-chat.botCreateOffer.openBot', COPY.openBot, values),
  origin: (t, values) => t('components.native-chat.botCreateOffer.origin', COPY.origin, values),
  originTemplate: (t, values) =>
    t('components.native-chat.botCreateOffer.originTemplate', COPY.originTemplate, values),
  watches: (t) => t('components.native-chat.botCreateOffer.watches', COPY.watches),
  does: (t) => t('components.native-chat.botCreateOffer.does', COPY.does),
  reports: (t) => t('components.native-chat.botCreateOffer.reports', COPY.reports),
  willPropose: (t) => t('components.native-chat.botCreateOffer.willPropose', COPY.willPropose),
  takesOver: (t) => t('components.native-chat.botCreateOffer.takesOver', COPY.takesOver),
  template: (t) => t('components.native-chat.botCreateOffer.template', COPY.template),
  runsOn: (t, values) => t('components.native-chat.botCreateOffer.runsOn', COPY.runsOn, values),
  runsOnLike: (t, values) =>
    t('components.native-chat.botCreateOffer.runsOnLike', COPY.runsOnLike, values),
  asksFor: (t, values) => t('components.native-chat.botCreateOffer.asksFor', COPY.asksFor, values),
  agentUnavailable: (t, values) =>
    t('components.native-chat.botCreateOffer.agentUnavailable', COPY.agentUnavailable, values),
  modelLine: (t, values) =>
    t('components.native-chat.botCreateOffer.modelLine', COPY.modelLine, values),
  modelWithEffortLine: (t, values) =>
    t('components.native-chat.botCreateOffer.modelWithEffortLine', COPY.modelWithEffortLine, values)
}

export function botCreateOfferSay(t: Translate): BotCreateOfferSay {
  return (id, values) => PIECES[id](t, values)
}
