// The web twin: the iOS date picker is an @expo/ui native view the web build stubs to its
// children, which draws the title and no control. This one is a text input committing on blur
// or submit — react-native-web has no date picker primitive — parsing the catalog's own value
// forms, so the bound model keeps receiving the ISO string the native path writes.
import { DateTimeInputApi } from "@a2ui/web_core/v0_9/basic_catalog";
import React, { useEffect, useState } from "react";
import { Text, TextInput, useColorScheme, View } from "react-native";
import { useCSSVariable } from "uniwind";

import { createReactComponent } from "../../adapter";
import { parseCalendarValue } from "./calendarValue";

const pad = (value: number): string => String(value).padStart(2, "0");

function inputFormat(date: Date, enableDate: boolean, enableTime: boolean): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (enableDate && enableTime) return `${day}T${time}`;
  if (enableTime) return time;
  return day;
}

// parseCalendarValue normalizes what it cannot reject — 2026-02-30 becomes 03-02, 25:00 the
// next day — so the entered fields are checked before the conversion, and a field that
// normalizes is a field the user did not mean.
function parseCalendarFields(text: string): Date | undefined {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    const date = new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
    return date.getFullYear() === Number(dateOnly[1]) &&
      date.getMonth() === Number(dateOnly[2]) - 1 &&
      date.getDate() === Number(dateOnly[3])
      ? date
      : undefined;
  }
  const timeOnly = /^(\d{2}):\d{2}(?::\d{2})?$/.exec(text);
  if (timeOnly) {
    const hour = Number(timeOnly[1]);
    return hour <= 23 ? parseCalendarValue(text) : undefined;
  }
  return parseCalendarValue(text);
}

export const DateTimeInput = createReactComponent(DateTimeInputApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const [lightMuted, darkMuted] = useCSSVariable([
    "--color-a2ui-text-muted",
    "--color-a2ui-dark-text-muted",
  ]);
  const [lightBorder, darkBorder] = useCSSVariable([
    "--color-a2ui-border",
    "--color-a2ui-dark-border",
  ]);
  const [lightSurface, darkSurface] = useCSSVariable([
    "--color-a2ui-surface",
    "--color-a2ui-dark-surface",
  ]);
  const enableDate = props.enableDate !== false;
  const enableTime = props.enableTime === true;
  const validationMessage = props.validationErrors?.[0];
  const parsed = parseCalendarValue(props.value);
  const formatted =
    parsed === undefined ? "" : inputFormat(parsed, enableDate, enableTime);
  const [draft, setDraft] = useState(formatted);

  // A data-model change from outside the field replaces the draft; typing never fights it.
  useEffect(() => {
    setDraft(formatted);
  }, [formatted]);

  const commit = (text: string): void => {
    // Blurring an untouched field rewrites nothing: the text is the bound value's own display.
    if (text === formatted) return;
    const date = parseCalendarFields(text);
    if (date === undefined) {
      setDraft(formatted);
      return;
    }
    // The hidden half of the value stays the bound one's: a time-only edit keeps the bound
    // date, a date-only edit keeps the bound time.
    let merged = date;
    if (parsed !== undefined && enableDate !== enableTime) {
      merged =
        enableTime && !enableDate
          ? new Date(
              parsed.getFullYear(),
              parsed.getMonth(),
              parsed.getDate(),
              date.getHours(),
              date.getMinutes(),
              date.getSeconds(),
            )
          : new Date(
              date.getFullYear(),
              date.getMonth(),
              date.getDate(),
              parsed.getHours(),
              parsed.getMinutes(),
              parsed.getSeconds(),
            );
    }
    // A time-only bound parses against today, but the merged value sits on the bound date; a
    // full timestamp bound already carries its own date and keeps its interval.
    const anchorToBounds = (bound: Date | undefined, raw: unknown): Date | undefined => {
      if (bound === undefined || !enableTime || enableDate) {
        return bound;
      }
      if (typeof raw !== "string" || /^\d{4}-/.test(raw)) {
        return bound;
      }
      return new Date(
        merged.getFullYear(),
        merged.getMonth(),
        merged.getDate(),
        bound.getHours(),
        bound.getMinutes(),
        bound.getSeconds(),
      );
    };
    const lower = anchorToBounds(parseCalendarValue(props.min), props.min);
    const upper = anchorToBounds(parseCalendarValue(props.max), props.max);
    // A date-only upper bound parses to local midnight, but the merged value keeps the bound's
    // time of day: the bound covers its whole calendar day, so the check is exclusive at the
    // next midnight. A full timestamp bound keeps its exact instant.
    const upperIsDateOnly =
      enableDate &&
      !enableTime &&
      typeof props.max === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(props.max);
    const upperLimit =
      upper !== undefined && upperIsDateOnly
        ? new Date(upper.getFullYear(), upper.getMonth(), upper.getDate() + 1)
        : upper;
    const inBounds =
      (lower === undefined || merged >= lower) &&
      (upperLimit === undefined ||
        (upperIsDateOnly ? merged < upperLimit : merged <= upperLimit));
    if (!inBounds) {
      // Out of bounds: the bound value stays, and the field snaps back to it.
      setDraft(formatted);
      return;
    }
    props.setValue(merged.toISOString());
  };

  return (
    <View className="m-a2ui-leaf w-full gap-1">
      {props.label ? (
        <Text className="text-sm font-semibold text-a2ui-text dark:text-a2ui-dark-text">
          {props.label}
        </Text>
      ) : null}
      <TextInput
        value={draft}
        onChangeText={setDraft}
        accessibilityLabel={props.label}
        placeholder={enableTime ? (enableDate ? 'YYYY-MM-DDTHH:mm' : 'HH:mm') : 'YYYY-MM-DD'}
        placeholderTextColor={String(colorScheme === "dark" ? darkMuted : lightMuted)}
        onBlur={() => commit(draft)}
        onSubmitEditing={() => commit(draft)}
        className="min-h-11 w-full rounded-lg border px-3 py-2 text-sm text-a2ui-text dark:text-a2ui-dark-text"
        style={{
          borderColor: String(colorScheme === "dark" ? darkBorder : lightBorder),
          backgroundColor: String(colorScheme === "dark" ? darkSurface : lightSurface),
        }}
      />
      {validationMessage ? (
        <Text className="text-xs text-a2ui-danger dark:text-a2ui-dark-danger">
          {validationMessage}
        </Text>
      ) : null}
    </View>
  );
});