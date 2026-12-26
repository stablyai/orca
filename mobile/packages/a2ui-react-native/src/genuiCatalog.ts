import { basicCatalog } from "./basicCatalog";
import { defineNativeCatalog } from "./createCatalog";
import { GENUI_CATALOG_ID } from "./types";
import {
  Leaderboard,
  LeaderboardPresenter,
  LeaderboardSpec,
} from "./components/fixed/Leaderboard";

export const genuiCatalogSpecs = {
  Leaderboard: LeaderboardSpec,
};

export const genuiCatalog = defineNativeCatalog(
  genuiCatalogSpecs,
  {
    Leaderboard: LeaderboardPresenter,
  },
  {
    catalogId: GENUI_CATALOG_ID,
    includeBasicCatalog: true,
    basicCatalog,
  },
);

export { Leaderboard, LeaderboardPresenter, LeaderboardSpec };
