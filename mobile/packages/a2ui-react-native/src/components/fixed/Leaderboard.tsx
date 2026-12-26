import { DynamicValueSchema } from "@a2ui/web_core/v0_9";
import { z } from "zod";
import { Text, View } from "react-native";
import { createReactComponent } from "../../adapter";
import type { ComponentPresenter, ComponentSpec } from "../../createCatalog";

type LeaderboardRow = {
  rank?: string | number;
  name: string;
  detail?: string;
  score?: string | number;
};

export const LeaderboardSpec = {
  description:
    "A polished mobile leaderboard or standings table. Use for rankings, scoreboards, top-N lists, and ordered comparisons.",
  props: z.object({
    title: DynamicValueSchema,
    subtitle: DynamicValueSchema.optional(),
    rows: DynamicValueSchema,
  }),
} satisfies ComponentSpec;

function asString(value: unknown): string {
  if (value === undefined || value === null) return "";
  return String(value);
}

function asRows(value: unknown): LeaderboardRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((row): row is Record<string, unknown> => {
      return row !== null && typeof row === "object";
    })
    .map((row, index) => ({
      rank: asString(row.rank || index + 1),
      name: asString(row.name || "Unknown"),
      detail: asString(row.detail),
      score: asString(row.score),
    }));
}

export const LeaderboardPresenter: ComponentPresenter<
  z.infer<typeof LeaderboardSpec.props>
> = ({ props }) => {
    const title = asString(props.title || "Leaderboard");
    const subtitle = asString(props.subtitle);
    const rows = asRows(props.rows);

    return (
      <View className="m-a2ui-leaf rounded-3xl border border-a2ui-border bg-transparent p-a2ui-container dark:border-a2ui-dark-border">
        <Text className="text-3xl font-extrabold leading-tight text-a2ui-text dark:text-a2ui-dark-text">
          {title}
        </Text>

        {subtitle ? (
          <Text className="mt-1 text-sm text-a2ui-text-muted dark:text-a2ui-dark-text-muted">
            {subtitle}
          </Text>
        ) : null}

        <View className="mt-5 flex-row items-center border-b border-a2ui-border pb-2 dark:border-a2ui-dark-border">
          <Text className="w-10 text-xs font-semibold uppercase tracking-widest text-a2ui-text-muted dark:text-a2ui-dark-text-muted">
            #
          </Text>
          <Text className="flex-1 text-xs font-semibold uppercase tracking-widest text-a2ui-text-muted dark:text-a2ui-dark-text-muted">
            Name
          </Text>
          <Text className="w-24 text-right text-xs font-semibold uppercase tracking-widest text-a2ui-text-muted dark:text-a2ui-dark-text-muted">
            Score
          </Text>
        </View>

        <View>
          {rows.map((row, index) => {
            const rank = row.rank ?? index + 1;
            const score = row.score ?? "";
            const isLast = index === rows.length - 1;

            return (
              <View
                key={`${rank}-${row.name}-${index}`}
                className={`flex-row items-center py-3 ${
                  isLast ? "" : "border-b border-a2ui-border dark:border-a2ui-dark-border"
                }`}
              >
                <Text className="w-10 text-base font-semibold text-a2ui-text dark:text-a2ui-dark-text">
                  {String(rank)}
                </Text>

                <View className="min-w-0 flex-1 pr-3">
                  <Text
                    className="text-base font-semibold text-a2ui-text dark:text-a2ui-dark-text"
                    numberOfLines={1}
                  >
                    {row.name}
                  </Text>
                  {row.detail ? (
                    <Text
                      className="mt-0.5 text-sm italic text-a2ui-text-muted dark:text-a2ui-dark-text-muted"
                      numberOfLines={1}
                    >
                      {row.detail}
                    </Text>
                  ) : null}
                </View>

                <Text
                  className="w-24 text-right text-base font-semibold text-a2ui-text dark:text-a2ui-dark-text"
                  numberOfLines={1}
                >
                  {String(score)}
                </Text>
              </View>
            );
          })}
        </View>
      </View>
    );
  };

export const Leaderboard = createReactComponent(
  {
    name: "Leaderboard",
    schema: LeaderboardSpec.props,
  },
  ({ props }) => <LeaderboardPresenter props={props} />,
);
