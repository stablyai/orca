import { ChoicePickerApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { Column, Host, RadioButton, Row, Text as ComposeText } from "@expo/ui/jetpack-compose";
import { fillMaxWidth, padding, paddingAll } from "@expo/ui/jetpack-compose/modifiers";
import React from "react";
import { useColorScheme } from "react-native";

import { createReactComponent } from "../../adapter";

type ChoiceOption = {
  label: string;
  value: string;
};

function normalizeOptions(options: unknown): ChoiceOption[] {
  return Array.isArray(options)
    ? options.filter(
        (option): option is ChoiceOption =>
          option !== null &&
          typeof option === "object" &&
          typeof (option as ChoiceOption).label === "string" &&
          typeof (option as ChoiceOption).value === "string",
      )
    : [];
}

function selectedValue(value: unknown): string | null {
  return Array.isArray(value) && typeof value[0] === "string" ? value[0] : null;
}

export const ChoicePicker = createReactComponent(ChoicePickerApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const options = normalizeOptions(props.options);
  const selection = selectedValue(props.value);
  const validationMessage = props.validationErrors?.[0];

  const selectOption = (value: string) => {
    props.setValue([value]);
  };

  return (
    <Host
      colorScheme={colorScheme === "dark" ? "dark" : "light"}
      matchContents={{ vertical: true }}
      style={{ width: "100%" }}
    >
      <Column modifiers={[fillMaxWidth(), paddingAll(4)]} verticalArrangement={{ spacedBy: 6 }}>
        {props.label ? (
          <ComposeText style={{ fontSize: 14, fontWeight: "600" }}>{props.label}</ComposeText>
        ) : null}
        {options.map((option) => (
          <Row
            key={option.value}
            modifiers={[fillMaxWidth(), padding(0, 8, 0, 8)]}
            verticalAlignment="center"
          >
            <RadioButton
              selected={selection === option.value}
              onClick={() => selectOption(option.value)}
            />
            <ComposeText modifiers={[padding(8, 0, 0, 0)]}>{option.label}</ComposeText>
          </Row>
        ))}
        {validationMessage ? (
          <ComposeText color="#dc2626" style={{ fontSize: 12 }}>
            {validationMessage}
          </ComposeText>
        ) : null}
      </Column>
    </Host>
  );
});
